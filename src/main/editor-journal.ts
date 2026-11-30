import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, readdir, rename, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { normalizePositions } from '../shared/outline-normalize.ts'
import type { OutlineRecoveryCopy, OutlineRecoveryOffer } from '../shared/outline-disk-change'
import { stageTextAtomicAsync, type AsyncStagedWrite } from './atomic-file.ts'
import { recoveryPathHash } from './outline-recovery.ts'
import { trackWrite } from './write-queues.ts'

const MAX_VERSIONS = 20
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const MIN_AGE = 30 * DAY
const MAX_AGE = 180 * DAY
const VERSION = /^(\d+)-[a-f0-9-]{36}\.json$/
const LEGACY_OFFER_ID = /^\d+-[a-f0-9]{64}$/
const OFFER_ID = /^\d+-(?:[a-f0-9-]{36}-)?[a-f0-9]{64}$/
const TALK_ID = /^talk-[a-f0-9]{64}$/
const OWNER = 'owner.json'
const HASH_JSON = /^[a-f0-9]{64}\.json$/
const MOVE = /^\d{16}-[a-f0-9-]{36}\.json$/
const COMPLETED_MOVE = /^\d{16}-[a-f0-9-]{36}\.done\.json$/
const VERSION_GROUP = /^[A-Za-z0-9._-]+-[a-f0-9]{12}$/

export const editorTextHash = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex')

/** The talk folder survives outline writes, slug changes and the app's same-volume moves. */
export async function recoveryTalkIdentity(realPath: string): Promise<string | undefined> {
  try {
    const folder = await lstat(dirname(realPath), { bigint: true })
    if (folder.isDirectory() && folder.ino > 0n && folder.birthtimeNs > 0n) {
      return 'talk-' + editorTextHash(`${folder.ino}:${folder.birthtimeNs}`)
    }
  } catch { /* a legacy path receipt still pins its offer membership */ }
}

export interface JournalSource {
  outlinePath: string
  baseDiskHash: string
  appVersion: string
  talkId?: string
}

export interface EditorUndoSnapshot {
  dirty: boolean
  history: unknown
}

interface JournalNote extends JournalSource {
  savedAt: number
  textHash: string
  acknowledgedDiskHash?: string
}

const fileKey = (outlinePath: string): string => {
  const slug = basename(outlinePath).replace(/(?:-outline)?\.md$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80)
  return `${slug || 'talk'}-${recoveryPathHash(outlinePath)}`
}

async function removeFile(path: string): Promise<void> {
  try { await unlink(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function list(folder: string) {
  try { return await readdir(folder, { withFileTypes: true }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return []
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  try { return (await lstat(path)).isFile() ? JSON.parse(await readFile(path, 'utf8')) as T : null }
  catch { return null }
}

const stage = (path: string, text: string) => stageTextAtomicAsync(path, text, 0o600)
const writeText = async (path: string, text: string) => (await stage(path, text)).commit()
const writeJson = (path: string, value: unknown) => writeText(path, JSON.stringify(value))

type DraftWrite = { source: JournalSource; text: string; undoHistory?: unknown }
type PendingSave = { draft: DraftWrite; done: Promise<void> }

const MOVE_STEPS = ['current', 'undo', 'versions', 'offers'] as const
type MoveStep = typeof MOVE_STEPS[number]
type StableOffer = { talkId: string; id: string }
type DraftOwner = { textHash: string; talkId?: string }
type JournalMove = {
  from: string
  to: string
  steps?: MoveStep[]
  offerIds?: string[]
  stableOffers?: StableOffer[]
  currentDraft?: DraftOwner | null
  talkId?: string
}
type UndoRecord = { outlinePath?: string; docHash: string; history: unknown }
type FrozenDraft = OutlineRecoveryCopy & { outlinePath?: string; baseDiskHash?: string }
type MoveReceipt = { file: string; pairs: JournalMove[] }
type OfferLocation = { folder: string; id: string; copyOnly?: boolean }
type StableOfferEntry = StableOffer & { outlinePath?: string }
const validTalkId = (id: unknown): id is string => typeof id === 'string' && TALK_ID.test(id)
const answerFile = (folder: string, id: string) => join(folder, id + '.answered.json')
const anchorFile = (folder: string, id: string) => join(folder, id + '.path.json')

/** Recovery lives in userData, behind one queue per talk. Move receipts can span
 *  many paths, so their replay takes an exclusive turn across those queues. */
export function createEditorJournal(
  dir: string, now: () => number = Date.now, identifyTalk?: (path: string) => Promise<string | undefined>,
) {
  const history = join(dir, 'versions')
  const offeredRoot = join(dir, 'offered')
  const offeredFolder = (outlinePath: string, talkId?: string) => join(offeredRoot, talkId ?? fileKey(outlinePath))
  const undoRoot = join(dir, 'moved-undo')
  const movesRoot = join(dir, 'moves')
  let lastSavedAt = 0
  const tails = new Map<string, Promise<unknown>>()
  const pendingSaves = new Map<string, PendingSave>()
  let exclusiveTail: Promise<unknown> = Promise.resolve()

  function enqueueKeys<T>(keys: string[], work: () => Promise<T>, writes = true): Promise<T> {
    const previous = keys.map(key => {
      pendingSaves.delete(key)
      return tails.get(key) ?? exclusiveTail
    })
    const tail = Promise.allSettled(previous).then(work).finally(() => {
      for (const key of keys) if (tails.get(key) === tail) tails.delete(key)
    })
    for (const key of keys) tails.set(key, tail)
    return writes ? trackWrite('editor-journal', tail) : tail
  }

  function enqueue<T>(path: string, work: () => Promise<T>, writes = true, talkId?: string): Promise<T> {
    const key = fileKey(path)
    return enqueueKeys(talkId ? [key, talkId] : [key], work, writes)
  }

  function exclusive<T>(work: () => Promise<T>): Promise<T> {
    pendingSaves.clear()
    const previous = [exclusiveTail, ...tails.values()]
    tails.clear()
    const operation = trackWrite('editor-journal', Promise.allSettled(previous).then(work))
    exclusiveTail = operation.catch(() => undefined)
    return operation
  }

  async function flush(): Promise<void> {
    // Called at will-quit, after windows can no longer admit journal work.
    await Promise.allSettled([exclusiveTail, ...tails.values()])
  }

  async function current(outlinePath: string): Promise<{ copy: OutlineRecoveryCopy; note?: JournalNote } | null> {
    const key = fileKey(outlinePath)
    const path = join(dir, `${key}.md`)
    try {
      const file = await lstat(path)
      if (!file.isFile()) return null
      const text = await readFile(path, 'utf8')
      let note: JournalNote | undefined
      // A crash between the two renames can leave an older note beside the new, complete text.
      const notePath = join(dir, `${key}.json`)
      try {
        if ((await lstat(notePath)).isFile()) {
          const candidate = JSON.parse(await readFile(notePath, 'utf8')) as JournalNote
          if (candidate.outlinePath === outlinePath && candidate.textHash === editorTextHash(text) &&
              Number.isFinite(candidate.savedAt) &&
              (candidate.talkId === undefined || TALK_ID.test(candidate.talkId))) note = candidate
        }
      } catch { /* the current Markdown is independently recoverable */ }
      return { copy: { text, savedAt: note?.savedAt ?? file.mtimeMs }, note }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async function pruneFiles(files: Array<{ path: string; at: number }>, now: number, remove = removeFile): Promise<void> {
    files.sort((a, b) => b.at - a.at)
    for (const [index, file] of files.entries()) {
      const age = now - file.at
      if (age >= MIN_AGE && (index >= MAX_VERSIONS || age >= MAX_AGE)) await remove(file.path)
    }
  }

  async function pruneGroup(folder: string, at: number): Promise<void> {
    const versions = (await list(folder)).flatMap(file => {
      const match = file.isFile() && VERSION.exec(file.name)
      return match ? [{ name: file.name, savedAt: Number(match[1]) }] : []
    }).sort((a, b) => b.savedAt - a.savedAt)
    const samples = new Set<string>()
    for (const [index, version] of versions.entries()) {
      const age = at - version.savedAt
      const bucket = age < DAY ? `hour:${Math.floor(version.savedAt / HOUR)}`
        : age < MIN_AGE ? `day:${Math.floor(version.savedAt / DAY)}` : undefined
      const sample = bucket !== undefined && !samples.has(bucket)
      if (bucket !== undefined) samples.add(bucket)
      if (index >= MAX_VERSIONS && !sample) await removeFile(join(folder, version.name))
    }
  }

  async function discard(outlinePath: string): Promise<void> {
    const key = fileKey(outlinePath)
    await removeFile(join(dir, `${key}.md`))
    await removeFile(join(dir, `${key}.json`))
  }

  async function offerIds(folder: string): Promise<string[]> {
    return (await list(folder)).flatMap(file => {
      const id = file.name.slice(0, -5)
      return file.isFile() && file.name.endsWith('.json') && OFFER_ID.test(id) ? [id] : []
    }).sort()
  }

  async function readOffer(folder: string, id: string): Promise<FrozenDraft | null> {
    const draft = await readJson<FrozenDraft>(join(folder, id + '.json'))
    return draft && typeof draft.text === 'string' && Number.isFinite(draft.savedAt) &&
      id.endsWith('-' + editorTextHash(draft.text)) ? draft : null
  }

  const answered = async (folder: string, id: string): Promise<boolean> =>
    Number.isFinite((await readJson<{ answeredAt: number }>(answerFile(folder, id)))?.answeredAt)

  async function writeOffer(folder: string, id: string, draft: FrozenDraft): Promise<void> {
    if (TALK_ID.test(basename(folder))) await writeJson(anchorFile(folder, id), { outlinePath: draft.outlinePath })
    await writeJson(join(folder, id + '.json'), draft)
  }

  async function freeze(outlinePath: string, copy: OutlineRecoveryCopy, baseDiskHash?: string, talkId?: string, receiptId?: string): Promise<void> {
    const folder = offeredFolder(outlinePath, talkId)
    const hash = editorTextHash(copy.text)
    const id = `${Math.trunc(copy.savedAt)}-${receiptId ?? randomUUID()}-${hash}`
    if (await answered(folder, id) || await readOffer(folder, id)) return
    const candidates = talkId ? (await offerIds(folder)).map(id => ({ folder, id })) : await legacyOffers(outlinePath, await pendingMoves())
    for (const candidate of candidates) {
      if (!candidate.id.endsWith('-' + hash)) continue
      const existing = await readOffer(candidate.folder, candidate.id)
      if (existing && !await answered(candidate.folder, candidate.id)) return
    }
    if (!talkId) await writeJson(join(folder, OWNER), { outlinePath })
    await writeOffer(folder, id, { ...copy, outlinePath, baseDiskHash })
  }

  async function pendingMoves(): Promise<MoveReceipt[]> {
    const entries = (await list(movesRoot)).filter(entry => entry.isFile() && MOVE.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name))
    const receipts: MoveReceipt[] = []
    for (const entry of entries) {
      const file = join(movesRoot, entry.name)
      const pairs = await readJson<JournalMove[]>(file)
      if (Array.isArray(pairs) && pairs.length && pairs.every(pair => typeof pair?.from === 'string' &&
          typeof pair?.to === 'string' && pair.from !== pair.to &&
          (pair.steps === undefined || Array.isArray(pair.steps) && pair.steps.every(step => MOVE_STEPS.includes(step))) &&
          (pair.offerIds === undefined || Array.isArray(pair.offerIds) && pair.offerIds.every(id => typeof id === 'string' && OFFER_ID.test(id))) &&
          (pair.stableOffers === undefined || Array.isArray(pair.stableOffers) &&
            pair.stableOffers.every(offer => validTalkId(offer?.talkId) && typeof offer.id === 'string' && OFFER_ID.test(offer.id))) &&
          (pair.currentDraft == null || typeof pair.currentDraft.textHash === 'string' &&
            (pair.currentDraft.talkId === undefined || validTalkId(pair.currentDraft.talkId))) &&
          (pair.talkId === undefined || validTalkId(pair.talkId)))) {
        receipts.push({ file, pairs })
      }
    }
    return receipts
  }

  function movesOffer(pair: JournalMove, id: string): boolean {
    return (!pair.steps || pair.steps.includes('offers')) &&
      (pair.offerIds === undefined ? LEGACY_OFFER_ID.test(id) : pair.offerIds.includes(id))
  }

  // Old builds stored offers in path buckets. Route only the exact offer IDs moved by
  // each receipt. An old bucket may contain offers from two different generations now.
  async function legacyOffers(outlinePath: string, receipts: MoveReceipt[], talkId?: string): Promise<OfferLocation[]> {
    const paths = new Set([outlinePath])
    const moves = receipts.flatMap(receipt => receipt.pairs)
    for (const pair of [...moves].reverse()) {
      if (!pair.steps || pair.steps.includes('offers')) {
        if (pair.talkId && pair.talkId === talkId) paths.add(pair.to)
        if (paths.has(pair.to)) paths.add(pair.from)
      }
    }
    const results: OfferLocation[] = []
    for (const path of paths) {
      const folder = offeredFolder(path)
      for (const id of await offerIds(folder)) {
        let owner = path
        let ownerId: string | undefined
        for (const pair of moves) {
          if (pair.from !== owner || !movesOffer(pair, id)) continue
          owner = pair.to
          ownerId = pair.talkId ?? ownerId
        }
        if (ownerId ? ownerId === talkId : owner === outlinePath) results.push({ folder, id })
      }
    }
    return results
  }

  async function stableOfferEntries(): Promise<StableOfferEntry[]> {
    const entries: StableOfferEntry[] = []
    for (const group of await list(offeredRoot)) {
      if (!group.isDirectory() || !TALK_ID.test(group.name)) continue
      const folder = join(offeredRoot, group.name)
      for (const id of await offerIds(folder)) {
        // Older records already carry this path in their payload. The small sidecar
        // lets routine discovery avoid loading every draft's text.
        const anchor = await readJson<{ outlinePath?: string }>(anchorFile(folder, id))
        const record = anchor ?? await readOffer(folder, id)
        if (record) entries.push({ talkId: group.name, id, outlinePath: record.outlinePath })
      }
    }
    return entries
  }

  function stableOfferMove(entry: StableOffer, receipts: MoveReceipt[]): JournalMove | undefined {
    let ownerId = entry.talkId
    let latest: JournalMove | undefined
    for (const { pairs } of receipts) {
      for (const pair of pairs) {
        if (pair.steps && !pair.steps.includes('offers')) continue
        if (!pair.stableOffers?.some(offer => offer.talkId === ownerId && offer.id === entry.id)) continue
        latest = pair
        ownerId = pair.talkId ?? ownerId
      }
    }
    return latest
  }

  async function draftOwner(outlinePath: string): Promise<DraftOwner | null> {
    const entry = await current(outlinePath)
    return entry && { textHash: editorTextHash(entry.copy.text), talkId: entry.note?.talkId }
  }

  async function readUndoRecord(path: string): Promise<UndoRecord | null> {
    const record = await readJson<UndoRecord>(path)
    return record && typeof record.docHash === 'string' && /^[a-f0-9]{64}$/.test(record.docHash) ? record : null
  }

  async function migrateCurrent(from: string, to: string, pair: JournalMove): Promise<void> {
    const entry = await current(from)
    if (!entry || pair.currentDraft === null) return
    if (pair.currentDraft && (pair.currentDraft.textHash !== editorTextHash(entry.copy.text) ||
        pair.currentDraft.talkId !== entry.note?.talkId)) return
    const differentOwner = entry.note?.talkId !== undefined && entry.note.talkId !== pair.talkId
    const target = await current(to)
    if (differentOwner) {
      await freeze(to, entry.copy, undefined, pair.talkId)
    } else if (!entry.note || target) {
      if (!target || entry.copy.text !== target.copy.text || entry.note?.baseDiskHash !== target.note?.baseDiskHash) {
        await freeze(to, entry.copy, entry.note?.baseDiskHash, entry.note?.talkId ?? pair.talkId)
      }
    } else {
      // If interrupted here, the source Markdown still exists. The note on its own
      // cannot make the destination look like a new draft.
      const key = fileKey(to)
      await writeJson(join(dir, key + '.json'), { ...entry.note, outlinePath: to, talkId: entry.note.talkId ?? pair.talkId })
      await writeText(join(dir, key + '.md'), entry.copy.text)
    }
    await discard(from)
  }

  async function migrateUndo(from: string, to: string): Promise<void> {
    const oldKey = fileKey(from), newKey = fileKey(to)
    const destination = join(dir, newKey + '.undo.json')
    const movedUndo = join(undoRoot, oldKey)
    const files = [join(dir, oldKey + '.undo.json'), ...(await list(movedUndo))
      .filter(file => file.isFile() && HASH_JSON.test(file.name)).map(file => join(movedUndo, file.name))]
    for (const path of files) {
      const record = await readUndoRecord(path)
      if (!record) continue
      const primary = await readUndoRecord(destination)
      const target = primary ? join(undoRoot, newKey, record.docHash + '.json') : destination
      // Keep the destination's undo stack if its document matches. For different
      // documents, retain both histories and select only a match for the loaded text.
      if (primary?.docHash !== record.docHash && !(await readUndoRecord(target))) {
        await writeJson(target, { ...record, outlinePath: to })
      }
      await removeFile(path)
    }
  }

  async function migrateVersions(from: string, to: string): Promise<void> {
    const source = join(history, fileKey(from)), destination = join(history, fileKey(to))
    for (const file of await list(source)) {
      if (!file.isFile() || !VERSION.test(file.name)) continue
      const path = join(source, file.name)
      const version = await readJson<JournalNote & { text: string }>(path)
      if (!version || typeof version.text !== 'string') continue
      await writeJson(join(destination, file.name), { ...version, outlinePath: to })
      await removeFile(path)
    }
  }

  async function migrateOffers(from: string, to: string, pair: JournalMove): Promise<void> {
    const legacy = offeredFolder(from)
    const locations = (await offerIds(legacy)).filter(id => movesOffer(pair, id)).map(id => ({ folder: legacy, id }))
    for (const offer of pair.stableOffers ?? []) locations.push({ folder: join(offeredRoot, offer.talkId), id: offer.id })
    if (!locations.length) return
    const destination = offeredFolder(to, pair.talkId)
    if (!pair.talkId) await writeJson(join(destination, OWNER), { outlinePath: to })
    let failure: unknown
    for (const { folder: source, id } of locations) {
      try {
        if (await fileAge(join(source, id + '.json')) === undefined) continue
        const draft = await readOffer(source, id)
        if (!draft) throw new Error('Unreadable offer in a journal move')
        const answer = await readJson<{ answeredAt: number }>(answerFile(source, id))
        if (answer && Number.isFinite(answer.answeredAt) && !await answered(destination, id)) {
          await writeJson(answerFile(destination, id), answer)
        }
        const existing = source === destination ? draft : await readOffer(destination, id)
        if (existing?.outlinePath !== to) {
          await writeOffer(destination, id, {
            ...draft, outlinePath: to,
            baseDiskHash: TALK_ID.test(basename(source)) && source !== destination ? undefined : draft.baseDiskHash,
          })
        }
        if (source !== destination) {
          await removeFile(join(source, id + '.json'))
          await removeFile(answerFile(source, id))
          await removeFile(anchorFile(source, id))
        }
      } catch (error) {
        failure ??= error
      }
    }
    if (failure) throw failure
  }

  async function resumeMoves(): Promise<void> {
    const migrations = { current: migrateCurrent, undo: migrateUndo, versions: migrateVersions, offers: migrateOffers }
    const blocked = new Set<string>()
    let failure: unknown
    for (const { file, pairs } of await pendingMoves()) {
      const remaining: JournalMove[] = []
      for (const pair of pairs) {
        const { from, to, steps = MOVE_STEPS } = pair
        if (blocked.has(from) || blocked.has(to)) {
          remaining.push(pair)
          blocked.add(from)
          blocked.add(to)
          continue
        }
        const failed: MoveStep[] = []
        for (const step of steps) {
          try { await migrations[step](from, to, pair) } catch (error) {
            failed.push(step)
            failure ??= error
          }
        }
        if (failed.length) {
          remaining.push({ ...pair, steps: failed })
          blocked.add(from)
          blocked.add(to)
        }
      }
      // Retain unfinished work only. A retry must not fetch fresh mutable drafts
      // from a path whose previous drafts have already moved.
      try {
        if (!remaining.length) {
          await writeJson(file, [])
          await rename(file, file.replace(/\.json$/, '.done.json')).catch(() => undefined)
        }
        else if (remaining.length !== pairs.length || remaining.some((pair, i) => pair !== pairs[i])) {
          await writeJson(file, remaining)
        }
      } catch (error) {
        failure ??= error
        // The old receipt still names every step. Leave related moves pending.
        for (const { from, to } of pairs) {
          blocked.add(from)
          blocked.add(to)
        }
      }
    }
    if (failure) throw failure
  }

  async function findMovedPaths(from: string, to: string, pending: JournalMove[]): Promise<string[]> {
    const paths = new Set(pending.map(pair => pair.to))
    const unresolved = new Set<string>()
    const owned = new Set<string>()
    const collect = async (key: string, files: string[]): Promise<void> => {
      if (!VERSION_GROUP.test(key)) return
      unresolved.add(key)
      for (const file of files) {
        const path = (await readJson<{ outlinePath?: string }>(file))?.outlinePath
        if (typeof path !== 'string' || !isAbsolute(path) || fileKey(path) !== key) continue
        owned.add(key)
        paths.add(path)
        break
      }
    }
    for (const file of await list(dir)) {
      if (!file.isFile()) continue
      const key = file.name.replace(/(?:\.undo)?\.json$|\.md$/, '')
      await collect(key, file.name.endsWith('.json') ? [join(dir, file.name)] : [])
    }
    for (const [root, match] of [
      [offeredRoot, (name: string) => name.endsWith('.json') && OFFER_ID.test(name.slice(0, -5))],
      [history, (name: string) => VERSION.test(name)],
      [undoRoot, (name: string) => HASH_JSON.test(name)],
    ] as const) {
      for (const group of await list(root)) {
        if (!group.isDirectory() || !VERSION_GROUP.test(group.name)) continue
        const folder = join(root, group.name)
        const records = (await list(folder)).filter(file => file.isFile() && match(file.name))
        if (records.length) await collect(group.name, [join(folder, OWNER), ...records.map(file => join(folder, file.name))])
      }
    }
    for (const key of owned) unresolved.delete(key)
    // Legacy undo and interrupted first writes may have only a hashed filename.
    // Match them against the files that actually moved, without following links.
    const findLegacy = async (folder: string): Promise<void> => {
      if (!unresolved.size) return
      for (const file of await list(folder)) {
        const path = join(folder, file.name)
        if (file.isDirectory()) await findLegacy(path)
        else if (file.isFile() && /\.md$/i.test(file.name)) {
          const previous = from + path.slice(to.length)
          if (unresolved.delete(fileKey(previous))) paths.add(previous)
        }
      }
    }
    await findLegacy(to)
    return [...paths].filter(path => path.startsWith(from + sep))
  }

  async function rekey(from: string, to: string, opts: { under?: boolean } = {}): Promise<void> {
    if (from === to) return
    const pending = await pendingMoves()
    const stable = (await stableOfferEntries()).map(entry => ({ entry, prior: stableOfferMove(entry, pending) }))
    const paths = new Set(opts.under ? await findMovedPaths(from, to, pending.flatMap(move => move.pairs)) : [from])
    if (opts.under) {
      for (const { entry, prior } of stable) {
        const path = prior?.to ?? entry.outlinePath
        if (path?.startsWith(from + sep)) paths.add(path)
      }
    }
    if (paths.size) {
      const last = pending.at(-1)
      const previousTime = last ? Number(basename(last.file).slice(0, 16)) : 0
      const at = String(Math.trunc(Math.max(now(), previousTime + 1))).padStart(16, '0')
      const pairs: JournalMove[] = []
      for (const path of paths) {
        const destination = to + path.slice(from.length)
        const talkId = await identifyTalk?.(destination)
        const offerIds = [...new Set((await legacyOffers(path, pending, talkId)).map(offer => offer.id))]
        const stableOffers = stable.flatMap(({ entry, prior }) => {
          if ((prior?.to ?? entry.outlinePath) !== path && (!talkId || prior || entry.talkId !== talkId)) return []
          const source = { talkId: entry.talkId, id: entry.id }
          return prior?.talkId && prior.talkId !== entry.talkId ? [source, { ...source, talkId: prior.talkId }] : [source]
        })
        const incoming = pending.flatMap(move => move.pairs).reverse().find(pair => pair.to === path && (!pair.steps || pair.steps.includes('current')))
        const currentDraft = await draftOwner(path) ?? incoming?.currentDraft ?? null
        pairs.push({ from: path, to: destination, offerIds, stableOffers, talkId, currentDraft })
      }
      await writeJson(join(movesRoot, `${at}-${randomUUID()}.json`), pairs)
    }
    await resumeMoves()
  }

  async function writeDraft({ source, text, undoHistory }: DraftWrite): Promise<void> {
    const key = fileKey(source.outlinePath)
    const savedAt = lastSavedAt = Math.max(now(), lastSavedAt + 1)
    const note: JournalNote = { ...source, savedAt, textHash: editorTextHash(text) }
    const folder = join(history, key)
    const files: AsyncStagedWrite[] = []
    try {
      files.push(await stage(join(dir, `${key}.md`), text))
      files.push(await stage(join(dir, `${key}.json`), JSON.stringify(note)))
      files.push(await stage(join(folder, `${savedAt}-${randomUUID()}.json`), JSON.stringify({ ...note, text })))
      for (const file of files) await file.commit()
    } finally {
      await Promise.all(files.map(file => file.discard()))
    }
    if (undoHistory !== undefined) await saveUndo(source.outlinePath, text, undoHistory)
    await pruneGroup(folder, now())
  }

  function save(source: JournalSource, text: string, undoHistory?: unknown): Promise<void> {
    const path = source.outlinePath
    const key = fileKey(path)
    const draft = { source, text, undoHistory }
    const pending = pendingSaves.get(key)
    if (pending) {
      pending.draft = draft
      return pending.done
    }
    const write: PendingSave = { draft, done: enqueue(path, async () => {
      if (pendingSaves.get(key) === write) pendingSaves.delete(key)
      await writeDraft(write.draft)
    }) }
    pendingSaves.set(key, write)
    return write.done
  }

  async function freezeCurrent(outlinePath: string, equivalent: (text: string) => boolean, talkId?: string): Promise<void> {
    const entry = await current(outlinePath)
    if (!entry) return
    // An interrupted Markdown/sidecar write can leave bytes with no proven owner.
    // A known move of another talk still owns that legacy slot until its current step settles.
    if ((await pendingMoves()).some(receipt => receipt.pairs.some(pair =>
      pair.from === outlinePath && (!pair.steps || pair.steps.includes('current')) &&
      (pair.currentDraft ? pair.currentDraft.textHash === editorTextHash(entry.copy.text) &&
        pair.currentDraft.talkId === entry.note?.talkId : pair.currentDraft === undefined && !entry.note?.talkId && pair.talkId !== talkId)
    ))) throw new Error('A pending journal move still owns this draft')
    const owner = entry.note?.talkId ?? talkId
    if (owner !== talkId || !equivalent(entry.copy.text)) {
      await freeze(outlinePath, entry.copy, entry.note?.baseDiskHash, owner)
    }
    await discard(outlinePath)
  }

  async function offerLocations(outlinePath: string, talkId?: string): Promise<OfferLocation[]> {
    const pending = await pendingMoves()
    const locations = await legacyOffers(outlinePath, pending, talkId)
    for (const entry of await stableOfferEntries()) {
      const move = stableOfferMove(entry, pending)
      // A recorded move is stronger evidence than either a stale path or folder identity.
      const identity = move ? move.talkId : entry.talkId
      const path = move?.to ?? entry.outlinePath
      const matchingIdentity = identity !== undefined && identity === talkId
      if (move?.talkId ? !matchingIdentity : !matchingIdentity && path !== outlinePath) continue
      locations.push({ folder: join(offeredRoot, entry.talkId), id: entry.id, copyOnly: entry.talkId !== talkId })
    }
    return locations.sort((a, b) => Number(a.id.split('-')[0]) - Number(b.id.split('-')[0]))
  }

  async function offered(outlinePath: string, diskHash: string, id?: string, talkId?: string): Promise<OutlineRecoveryOffer | null> {
    if (id !== undefined && !OFFER_ID.test(id)) return null
    const locations = await offerLocations(outlinePath, talkId)
    const candidates = new Map<string, OfferLocation[]>()
    for (const location of locations) {
      if (id !== undefined && id !== location.id) continue
      const group = candidates.get(location.id) ?? []
      group.push(location)
      candidates.set(location.id, group)
    }
    for (const [id, group] of candidates) {
      if ((await Promise.all(group.map(location => answered(location.folder, id)))).some(Boolean)) continue
      for (const location of [...group].sort((a, b) => Number(!!a.copyOnly) - Number(!!b.copyOnly))) {
        const draft = await readOffer(location.folder, id)
        if (!draft) continue
        const { text, savedAt } = draft
        const baseDiskHash = location.copyOnly ? undefined : draft.baseDiskHash
        return { text, savedAt, baseDiskHash, id, canRestore: !!baseDiskHash && baseDiskHash === diskHash }
      }
    }
    return null
  }

  function saveUndo(outlinePath: string, text: string, history: unknown): Promise<void> {
    return writeJson(join(dir, `${fileKey(outlinePath)}.undo.json`), {
      outlinePath, docHash: editorTextHash(text), history,
    })
  }

  async function fileAge(path: string): Promise<number | undefined> {
    try {
      const file = await lstat(path)
      return file.isFile() ? file.mtimeMs : undefined
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  async function pruneTalk(key: string, at: number): Promise<void> {
    const pending = await pendingMoves()
    if (pending.some(receipt => receipt.pairs.some(pair => fileKey(pair.from) === key || fileKey(pair.to) === key || pair.talkId === key || pair.stableOffers?.some(offer => offer.talkId === key)))) return
    const folder = join(offeredRoot, key)
    const answered: Array<{ path: string; at: number }> = []
    const suffix = '.answered.json'
    const answers = new Map<string, { marker: string; anchor: string }>()
    for (const entry of await list(folder)) {
      const id = entry.name.slice(0, -suffix.length)
      if (!entry.isFile() || !entry.name.endsWith(suffix) || !OFFER_ID.test(id)) continue
      const marker = join(folder, entry.name)
      const answer = await readJson<{ answeredAt: number }>(marker)
      const markerAt = await fileAge(marker)
      if (!answer || !Number.isFinite(answer.answeredAt) || markerAt === undefined) continue
      const path = join(folder, id + '.json')
      const draftAt = await fileAge(path)
      // Only the small answer record and file metadata are read during maintenance.
      const anchor = anchorFile(folder, id)
      const anchorAt = await fileAge(anchor)
      answered.push({ path, at: Math.max(Number(id.split('-')[0]), answer.answeredAt, markerAt, draftAt ?? 0, anchorAt ?? 0) })
      answers.set(path, { marker, anchor })
    }
    await pruneFiles(answered, at, async file => {
      const { marker, anchor } = answers.get(file)!
      await removeFile(file)
      await removeFile(anchor)
      await removeFile(marker)
    })
    const owner = join(folder, OWNER)
    const ownerAt = await fileAge(owner)
    if (ownerAt !== undefined && at - ownerAt >= MIN_AGE && (await list(folder)).every(file => file.name === OWNER)) {
      await removeFile(owner)
    }
    if (!(await list(folder)).length) await rmdir(folder).catch(() => undefined)
    if (TALK_ID.test(key)) return
    await pruneGroup(join(history, key), at)
    const undoFolder = join(undoRoot, key)
    const undoPaths = (await list(undoFolder)).filter(file => file.isFile() && HASH_JSON.test(file.name))
      .map(file => join(undoFolder, file.name))
    const currentAt = await fileAge(join(dir, key + '.md'))
    // The primary undo belongs to the current document even after a successful save
    // clears the mutable journal. Only displaced undo records are age-pruned.
    const undo: Array<{ path: string; at: number }> = []
    for (const path of undoPaths) {
      const mtime = await fileAge(path)
      if (mtime !== undefined) undo.push({ path, at: mtime })
    }
    await pruneFiles(undo, at)
    // Only an orphan sidecar is eligible. Markdown can survive even when its sidecar could not be committed.
    const note = join(dir, key + '.json')
    const noteAt = await fileAge(note)
    if (noteAt !== undefined && at - noteAt >= MAX_AGE && currentAt === undefined) {
      const previous = await readJson<JournalNote>(note)
      if (previous && typeof previous.outlinePath === 'string' && fileKey(previous.outlinePath) === key &&
          Number.isFinite(previous.savedAt) && at - previous.savedAt >= MAX_AGE) await removeFile(note)
    }
  }

  async function prune(): Promise<void> {
    const at = now()
    const keys = new Set<string>()
    for (const root of [history, offeredRoot, undoRoot]) {
      for (const group of await list(root)) {
        if (group.isDirectory() && (VERSION_GROUP.test(group.name) || root === offeredRoot && TALK_ID.test(group.name))) keys.add(group.name)
      }
    }
    for (const file of await list(dir)) {
      const key = file.name.replace(/\.json$/, '')
      if (file.isFile() && key !== file.name && VERSION_GROUP.test(key)) keys.add(key)
    }
    for (const key of keys) await enqueueKeys([key], () => pruneTalk(key, at))
    await enqueueKeys(['completed-moves'], async () => {
      const receipts: Array<{ path: string; at: number }> = []
      for (const file of await list(movesRoot)) {
        if (!file.isFile() || !MOVE.test(file.name) && !COMPLETED_MOVE.test(file.name)) continue
        const path = join(movesRoot, file.name)
        const pairs = await readJson<unknown>(path)
        const mtime = await fileAge(path)
        if (Array.isArray(pairs) && pairs.length === 0 && mtime !== undefined) receipts.push({ path, at: mtime })
      }
      await pruneFiles(receipts, at)
    })
  }

  return {
    save,
    flush,
    clean: (path: string, text: string, verified: boolean, undoHistory?: unknown, talkId?: string) => enqueue(path, async () => {
      if (verified) await discard(path)
      else await freezeCurrent(path, () => false, talkId)
      if (undoHistory !== undefined) await saveUndo(path, text, undoHistory)
    }, true, talkId),
    freeze: (path: string, copy: OutlineRecoveryCopy, baseDiskHash?: string, talkId?: string, receiptId?: string) =>
      enqueue(path, () => freeze(path, copy, baseDiskHash, talkId, receiptId), true, talkId),
    freezeCurrent: (path: string, equivalent: (text: string) => boolean, talkId?: string) =>
      enqueue(path, () => freezeCurrent(path, equivalent, talkId), true, talkId),
    offered: (path: string, diskHash: string, id?: string, talkId?: string) =>
      enqueue(path, () => offered(path, diskHash, id, talkId), false, talkId),
    dismissOffer: (outlinePath: string, id: string, talkId?: string) => exclusive(async () => {
      if (!OFFER_ID.test(id)) return false
      let found = false
      for (const location of await offerLocations(outlinePath, talkId)) {
        if (location.id !== id) continue
        const draft = await readOffer(location.folder, id)
        if (!draft) continue
        found = true
        if (!await answered(location.folder, id)) {
          await writeJson(answerFile(location.folder, id), { answeredAt: now() })
        }
      }
      return found
    }),
    rekey: (from: string, to: string, opts?: { under?: boolean }) => exclusive(() => rekey(from, to, opts)),
    resumeMoves: () => exclusive(resumeMoves),
    read: (outlinePath: string, fileMtime = -Infinity, fileHash?: string) => enqueue(outlinePath, async () => {
      const entry = await current(outlinePath)
      if (!entry) return null
      if (entry.copy.savedAt > fileMtime || (fileHash && entry.note?.acknowledgedDiskHash === fileHash)) return entry.copy
      return null
    }, false),
    acknowledge: (outlinePath: string, savedText: string, submittedText = savedText) => enqueue(outlinePath, async () => {
      const entry = await current(outlinePath)
      if (entry && (entry.copy.text === savedText || entry.copy.text === submittedText ||
          normalizePositions(entry.copy.text) === submittedText)) await discard(outlinePath)
      else if (entry?.note) {
        // A save started before these edits may finish afterwards and give the file a newer mtime.
        await writeJson(join(dir, `${fileKey(outlinePath)}.json`), {
          ...entry.note, acknowledgedDiskHash: editorTextHash(savedText)
        })
      }
    }),
    discard: (path: string) => enqueue(path, () => discard(path)),
    saveUndo: (path: string, text: string, history: unknown) => enqueue(path, () => saveUndo(path, text, history)),
    readUndo: (outlinePath: string, loadedText: string) => enqueue(outlinePath, async () => {
      const key = fileKey(outlinePath)
      const hash = editorTextHash(loadedText)
      const primary = await readUndoRecord(join(dir, key + '.undo.json'))
      if (primary?.docHash === hash) return primary.history ?? null
      const moved = await readUndoRecord(join(undoRoot, key, hash + '.json'))
      return moved?.docHash === hash ? moved.history ?? null : null
    }, false),
    prune,
  }
}
