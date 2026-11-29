import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, readdir, unlink } from 'node:fs/promises'
import { basename, isAbsolute, join, sep } from 'node:path'
import { normalizePositions } from '../shared/outline-normalize.ts'
import type { OutlineRecoveryCopy, OutlineRecoveryOffer } from '../shared/outline-disk-change'
import { stageTextAtomicAsync, type AsyncStagedWrite } from './atomic-file.ts'
import { recoveryPathHash } from './outline-recovery.ts'
import { trackWrite } from './write-queues.ts'

const MAX_VERSIONS = 20
const MAX_AGE = 7 * 24 * 60 * 60_000
const VERSION = /^(\d+)-[a-f0-9-]{36}\.json$/
const OFFER_ID = /^\d+-[a-f0-9]{64}$/
const OWNER = 'owner.json'
const HASH_JSON = /^[a-f0-9]{64}\.json$/
const MOVE = /^\d{16}-[a-f0-9-]{36}\.json$/
const VERSION_GROUP = /^[A-Za-z0-9._-]+-[a-f0-9]{12}$/

export const editorTextHash = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex')

export interface JournalSource {
  outlinePath: string
  baseDiskHash: string
  appVersion: string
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
type JournalMove = { from: string; to: string; steps?: MoveStep[] }
type UndoRecord = { outlinePath?: string; docHash: string; history: unknown }
type FrozenDraft = OutlineRecoveryCopy & { outlinePath?: string; baseDiskHash?: string }

/** Recovery lives in userData, behind one queue per talk. Move receipts can span
 *  many paths, so their replay takes an exclusive turn across those queues. */
export function createEditorJournal(dir: string, now: () => number = Date.now) {
  const history = join(dir, 'versions')
  const offeredRoot = join(dir, 'offered')
  const offeredFolder = (outlinePath: string) => join(offeredRoot, fileKey(outlinePath))
  const undoRoot = join(dir, 'moved-undo')
  const movesRoot = join(dir, 'moves')
  let lastSavedAt = 0
  const tails = new Map<string, Promise<unknown>>()
  const pendingSaves = new Map<string, PendingSave>()
  let exclusiveTail: Promise<unknown> = Promise.resolve()

  function enqueue<T>(path: string, work: () => Promise<T>, writes = true): Promise<T> {
    pendingSaves.delete(path)
    const previous = tails.get(path) ?? exclusiveTail
    const tail = previous.then(work, work).finally(() => {
      if (tails.get(path) === tail) tails.delete(path)
    })
    tails.set(path, tail)
    return writes ? trackWrite('editor-journal', tail) : tail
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
              Number.isFinite(candidate.savedAt)) note = candidate
        }
      } catch { /* the current Markdown is independently recoverable */ }
      return { copy: { text, savedAt: note?.savedAt ?? file.mtimeMs }, note }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async function pruneGroup(folder: string, at: number): Promise<void> {
    const files = (await list(folder)).flatMap(file => {
      const match = file.isFile() && VERSION.exec(file.name)
      return match ? [{ name: file.name, at: Number(match[1]) }] : []
    }).sort((a, b) => b.at - a.at)
    for (const [index, version] of files.entries()) {
      if (index >= MAX_VERSIONS || version.at < at - MAX_AGE) await removeFile(join(folder, version.name))
    }
  }

  async function discard(outlinePath: string): Promise<void> {
    const key = fileKey(outlinePath)
    await removeFile(join(dir, `${key}.md`))
    await removeFile(join(dir, `${key}.json`))
  }

  async function offerPaths(outlinePath: string): Promise<string[]> {
    return (await list(offeredFolder(outlinePath))).flatMap(file => {
      const id = file.name.slice(0, -5)
      return file.isFile() && file.name.endsWith('.json') && OFFER_ID.test(id) ? [id] : []
    }).sort()
  }

  async function readOffer(folder: string, id: string): Promise<FrozenDraft | null> {
    const draft = await readJson<FrozenDraft>(join(folder, id + '.json'))
    return draft && typeof draft.text === 'string' && Number.isFinite(draft.savedAt) &&
      id.endsWith('-' + editorTextHash(draft.text)) ? draft : null
  }

  async function freeze(outlinePath: string, copy: OutlineRecoveryCopy, baseDiskHash?: string): Promise<void> {
    const folder = offeredFolder(outlinePath)
    const hash = editorTextHash(copy.text)
    for (const id of await offerPaths(outlinePath)) {
      if (id.endsWith('-' + hash) && await readOffer(folder, id)) return
    }
    // Establish ownership before any offer can land. Each offer can also identify its folder
    // if the owner note goes missing. Ordinary journal rotation cannot touch these snapshots.
    await writeJson(join(folder, OWNER), { outlinePath })
    await writeJson(join(folder, `${Math.trunc(copy.savedAt)}-${hash}.json`), { ...copy, outlinePath, baseDiskHash })
  }

  async function pendingMoves(): Promise<Array<{ file: string; pairs: JournalMove[] }>> {
    const entries = (await list(movesRoot)).filter(entry => entry.isFile() && MOVE.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name))
    const receipts: Array<{ file: string; pairs: JournalMove[] }> = []
    for (const entry of entries) {
      const file = join(movesRoot, entry.name)
      const pairs = await readJson<JournalMove[]>(file)
      if (Array.isArray(pairs) && pairs.every(pair => typeof pair?.from === 'string' &&
          typeof pair?.to === 'string' && pair.from !== pair.to &&
          (pair.steps === undefined || Array.isArray(pair.steps) && pair.steps.every(step => MOVE_STEPS.includes(step))))) {
        receipts.push({ file, pairs })
      }
    }
    return receipts
  }

  async function pathsWithPendingOffers(outlinePath: string): Promise<string[]> {
    const paths = new Set([outlinePath])
    // A split offer remains reachable at the destination even while its file cannot move.
    for (const { pairs } of (await pendingMoves()).reverse()) {
      for (const { from, to, steps } of pairs) {
        if (paths.has(to) && (!steps || steps.includes('offers'))) paths.add(from)
      }
    }
    return [...paths]
  }

  async function readUndoRecord(path: string): Promise<UndoRecord | null> {
    const record = await readJson<UndoRecord>(path)
    return record && typeof record.docHash === 'string' && /^[a-f0-9]{64}$/.test(record.docHash) ? record : null
  }

  async function migrateCurrent(from: string, to: string): Promise<void> {
    const entry = await current(from)
    if (!entry) return
    const target = await current(to)
    if (!entry.note || target) {
      if (!target || entry.copy.text !== target.copy.text || entry.note?.baseDiskHash !== target.note?.baseDiskHash) {
        await freeze(to, entry.copy, entry.note?.baseDiskHash)
      }
    } else {
      // If interrupted here, the source Markdown still exists. The note on its own
      // cannot make the destination look like a new draft.
      const key = fileKey(to)
      await writeJson(join(dir, key + '.json'), { ...entry.note, outlinePath: to })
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

  async function migrateOffers(from: string, to: string): Promise<void> {
    const source = offeredFolder(from), destination = offeredFolder(to)
    const ids = await offerPaths(from)
    if (!ids.length) return
    await writeJson(join(destination, OWNER), { outlinePath: to })
    let failure: unknown
    for (const id of ids) {
      const draft = await readOffer(source, id)
      if (!draft) continue // Leave malformed data in place.
      try {
        if (!(await readOffer(destination, id))) {
          await writeJson(join(destination, id + '.json'), { ...draft, outlinePath: to })
        }
        await removeFile(join(source, id + '.json'))
      } catch (error) {
        failure ??= error
      }
    }
    if (!(await offerPaths(from)).length) await removeFile(join(source, OWNER))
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
          try { await migrations[step](from, to) } catch (error) {
            failed.push(step)
            failure ??= error
          }
        }
        if (failed.length) {
          remaining.push({ from, to, steps: failed })
          blocked.add(from)
          blocked.add(to)
        }
      }
      // Retain unfinished work only. A retry must not fetch fresh mutable drafts
      // from a path whose previous drafts have already moved.
      try {
        if (!remaining.length) await removeFile(file)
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
    const paths = opts.under ? await findMovedPaths(from, to, pending.flatMap(move => move.pairs)) : [from]
    if (paths.length) {
      const last = pending.at(-1)
      const previousTime = last ? Number(basename(last.file).slice(0, 16)) : 0
      const at = String(Math.trunc(Math.max(now(), previousTime + 1))).padStart(16, '0')
      const pairs = paths.map(path => ({ from: path, to: to + path.slice(from.length) }))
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
    const draft = { source, text, undoHistory }
    const pending = pendingSaves.get(path)
    if (pending) {
      pending.draft = draft
      return pending.done
    }
    const write: PendingSave = { draft, done: enqueue(path, async () => {
      if (pendingSaves.get(path) === write) pendingSaves.delete(path)
      await writeDraft(write.draft)
    }) }
    pendingSaves.set(path, write)
    return write.done
  }

  async function freezeCurrent(outlinePath: string, equivalent: (text: string) => boolean): Promise<void> {
    const entry = await current(outlinePath)
    if (!entry) return
    if (!equivalent(entry.copy.text)) await freeze(outlinePath, entry.copy, entry.note?.baseDiskHash)
    await discard(outlinePath)
  }

  async function offered(outlinePath: string, diskHash: string, id?: string): Promise<OutlineRecoveryOffer | null> {
    if (id !== undefined && !OFFER_ID.test(id)) return null
    const paths = await pathsWithPendingOffers(outlinePath)
    const ids = id === undefined ? [...new Set((await Promise.all(paths.map(offerPaths))).flat())]
      .sort((a, b) => Number(a.split('-')[0]) - Number(b.split('-')[0])) : [id]
    for (const key of ids) {
      for (const path of paths) {
        const draft = await readOffer(offeredFolder(path), key)
        if (!draft) continue
        const { text, savedAt, baseDiskHash } = draft
        return { text, savedAt, baseDiskHash, id: key, canRestore: !!baseDiskHash && baseDiskHash === diskHash }
      }
    }
    return null
  }

  function saveUndo(outlinePath: string, text: string, history: unknown): Promise<void> {
    return writeJson(join(dir, `${fileKey(outlinePath)}.undo.json`), {
      outlinePath, docHash: editorTextHash(text), history,
    })
  }

  return {
    save,
    flush,
    clean: (path: string, text: string, verified: boolean, undoHistory?: unknown) => enqueue(path, async () => {
      if (verified) await discard(path)
      else await freezeCurrent(path, () => false)
      if (undoHistory !== undefined) await saveUndo(path, text, undoHistory)
    }),
    freeze: (path: string, copy: OutlineRecoveryCopy, baseDiskHash?: string) =>
      enqueue(path, () => freeze(path, copy, baseDiskHash)),
    freezeCurrent: (path: string, equivalent: (text: string) => boolean) =>
      enqueue(path, () => freezeCurrent(path, equivalent)),
    offered: (path: string, diskHash: string, id?: string) => enqueue(path, () => offered(path, diskHash, id), false),
    dismissOffer: (outlinePath: string, id: string) => exclusive(async () => {
      if (!OFFER_ID.test(id)) return false
      for (const path of await pathsWithPendingOffers(outlinePath)) {
        const folder = offeredFolder(path)
        if (await readOffer(folder, id)) await removeFile(join(folder, id + '.json'))
      }
      return true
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
    prune: () => exclusive(async () => {
      const at = now()
      for (const group of await list(history)) {
        if (group.isDirectory() && VERSION_GROUP.test(group.name)) await pruneGroup(join(history, group.name), at)
      }
    }),
  }
}
