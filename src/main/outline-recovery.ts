// Recovery copies of unsaved outline text (shared-talk ticket 01). When an editor save of a guarded talk
// is refused or fails, the editor's text is not on disk anywhere; a forced quit or a crash before the
// person chooses would lose it. So every such save also writes the text here:
//
//   <dir>/<talk-slug>-<path-hash>-<timestamp>-outline.md   the editor's text (a plain outline)
//   <dir>/<same name>-outline.md.path                      the talk's real outline path (plain text)
//   <dir>/index.json                                       path-hash → { outline path, file, savedAt }
//
// The path hash (sha256 of the talk's full real outline path, 12 hex digits) keeps two talks with one
// slug apart, and it is what a lookup uses, so the files alone identify each talk's copy: a corrupt or
// missing index.json is rebuilt from the files present (never loaded as empty), each copy's outline path
// read back from its `.path` note, so a rebuilt entry still moves with a later rename of its folder. One copy per talk, kept
// up to date (a newer save replaces it) and deleted after the talk's next successful save. The app's own
// rename or move of a talk moves its copy with it (`rekey`), so a copy is always offered on the next
// open of the talk it belongs to. Every operation is best-effort for the caller: it never blocks a save.
import { createHash, randomUUID } from 'crypto'
import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'fs/promises'
import { basename, join, sep } from 'path'
import type { OutlineRecoveryCopy } from '../shared/outline-disk-change.ts'
import { stageTextAtomic, stageTextAtomicAsync, writeTextAtomic, type StagedWrite } from './atomic-file.ts'
import { trackWrite } from './write-queues.ts'

interface MergeSnapshot { base: string; mine: string; disk: string; draft?: string }
interface MergeArchiveUse { owner: object; inUse(file: string): boolean }
interface MergeArchive { name: string; at: number }

export interface OutlineRecovery {
  /** Immutable merge inputs. Keep the newest 20 per talk for up to 14 days and protect referenced copies. */
  preserveMerge(realPath: string, snapshot: MergeSnapshot, use?: MergeArchiveUse): Promise<string>
  /** Keeps `text` as the recovery copy for the talk at `realPath` (replacing an older one). */
  save(realPath: string, text: string): Promise<void>
  /** Queues deletion now. Reload and Discard can wait for a journal operation in this turn. */
  clear(realPath: string, after?: Promise<void>): Promise<void>
  /** The talk's recovery copy, or null. */
  read(realPath: string): Promise<OutlineRecoveryCopy | null>
  /** Moves the mutable copy into another durable store while excluding save and clear. */
  take(realPath: string, preserve: (copy: OutlineRecoveryCopy) => void | Promise<void>): Promise<void>
  /** Queues the copy move now, optionally waiting for the journal's move before touching either path.
   *  With `under`, moves copies of talks inside the folder. */
  rekey(from: string, to: string, opts?: { under?: boolean }, after?: Promise<void>): Promise<void>
}

interface IndexEntry { path: string | null; file: string; savedAt: number }
type Index = Record<string, IndexEntry>

export const recoveryPathHash = (realPath: string): string => createHash('sha256').update(realPath, 'utf8').digest('hex').slice(0, 12)

const slugOf = (realPath: string): string =>
  (basename(realPath).replace(/-outline\.md$/i, '').replace(/\.md$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-') || 'talk').slice(0, 80)
const stamp = (at: number): string => new Date(at).toISOString().replace(/[:.]/g, '-')
// <slug>-<hash>-<YYYY-MM-DDTHH-MM-SS-mmmZ>-outline.md
const FILE = /^(.*)-([0-9a-f]{12})-(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)-outline\.md$/
const parseStamp = (s: string): number => Date.parse(s.replace(/^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, '$1:$2:$3.$4Z'))
const MERGE_FILE = /^.+-([0-9a-f]{12})-(?:(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/

export function createOutlineRecovery(dir: string, now: () => number = Date.now, options: {
  syncDirectory?: (folder: string) => Promise<void>
  preserveMoveCollision?: (target: string, copy: OutlineRecoveryCopy) => void | Promise<void>
} = {}): OutlineRecovery {
  const indexPath = join(dir, 'index.json')
  let index: Index | null = null
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const run = trackWrite('outline-recovery', chain.then(work))
    chain = run.catch(() => undefined)
    return run
  }

  const mergeFolder = join(dir, 'merges')
  const lastMergeByTalk = new Map<string, string>()
  const archiveUses = new Map<string, Map<object, MergeArchiveUse['inUse']>>()

  // Only our archive filenames are eligible; latest-unsaved copies and unknown files stay intact.
  // New names carry the timestamp so pruning need not load potentially large text snapshots.
  const mergeArchives = async (): Promise<Map<string, MergeArchive[]>> => {
    const names = await readdir(mergeFolder, { withFileTypes: true }).catch(() => [])
    const groups = new Map<string, MergeArchive[]>()
    for (const file of names) {
      const match = file.isFile() && MERGE_FILE.exec(file.name)
      if (!match) continue
      const at = match[2] ? parseStamp(match[2]) : await stat(join(mergeFolder, file.name)).then(s => s.mtimeMs, () => NaN)
      if (!Number.isFinite(at)) continue
      const group = groups.get(match[1]) ?? []
      group.push({ name: file.name, at }); groups.set(match[1], group)
    }
    return groups
  }

  const newestFirst = (a: MergeArchive, b: MergeArchive): number => b.at - a.at || b.name.localeCompare(a.name)

  const pruneMerges = async (groups: Map<string, MergeArchive[]>, keep?: string): Promise<void> => {
    const protectedNames = new Set(keep ? [keep] : [])
    for (const [name, uses] of archiveUses) {
      for (const [owner, inUse] of uses) {
        if (!inUse(join(mergeFolder, name))) uses.delete(owner)
      }
      if (uses.size) protectedNames.add(name)
      else archiveUses.delete(name)
    }
    for (const [hash, group] of groups) {
      group.sort((a, b) => Number(protectedNames.has(b.name)) - Number(protectedNames.has(a.name)) || newestFirst(a, b))
      for (const [i, file] of group.entries()) {
        if (protectedNames.has(file.name) || (i < 20 && file.at >= now() - 14 * 86400000)) continue
        await unlink(join(mergeFolder, file.name)).catch(() => undefined)
        if (lastMergeByTalk.get(hash) === file.name) lastMergeByTalk.delete(hash)
      }
    }
  }

  const filesFor = async (hash: string): Promise<string[]> => {
    let names: string[] = []
    try { names = await readdir(dir) } catch { return [] }
    return names.filter((name) => FILE.exec(name)?.[2] === hash)
  }

  // From the files alone: the newest copy per path hash (the outline path itself is not in the name).
  const rebuild = async (): Promise<Index> => {
    const rebuilt: Index = {}
    let names: string[] = []
    try { names = await readdir(dir) } catch { return rebuilt }
    for (const name of names) {
      const m = FILE.exec(name)
      if (!m) continue
      const savedAt = parseStamp(m[3])
      if (!rebuilt[m[2]] || rebuilt[m[2]].savedAt < savedAt) rebuilt[m[2]] = { path: null, file: name, savedAt }
    }
    // A copy written before the notes existed keeps path null: found by its own path's hash only.
    for (const [hash, entry] of Object.entries(rebuilt)) entry.path = await readNote(entry.file, hash)
    return rebuilt
  }

  const load = async (): Promise<Index> => {
    if (index) return index
    let raw: string | null = null
    try { raw = await readFile(indexPath, 'utf8') } catch { /* missing: rebuild */ }
    let parsed: unknown = null
    if (raw !== null) { try { parsed = JSON.parse(raw) } catch { parsed = null } }
    const valid = parsed && typeof parsed === 'object' && !Array.isArray(parsed) &&
      Object.values(parsed as Record<string, unknown>).every((e) => !!e && typeof (e as IndexEntry).file === 'string')
    index = valid ? parsed as Index : await rebuild()
    if (!valid && raw !== null) {
      console.warn('[outline-recovery] index.json was unreadable; rebuilt it from the copies present')
      await store(index).catch(() => undefined)
    }
    return index
  }
  const store = async (next: Index): Promise<void> => {
    const staged = await stageTextAtomicAsync(indexPath, JSON.stringify(next, null, 2), 0o600)
    await staged.commit()
  }

  // The `.path` note beside a copy: the talk's real outline path, which the path hash cannot give back.
  const noteOf = (file: string): string => join(dir, `${file}.path`)
  const writeNote = (file: string, realPath: string): Promise<void> => writeFile(noteOf(file), realPath, 'utf8')
  const readNote = async (file: string, hash: string): Promise<string | null> => {
    try {
      const path = (await readFile(noteOf(file), 'utf8')).trim()
      return path && recoveryPathHash(path) === hash ? path : null
    } catch { return null }
  }

  const removeAll = async (hash: string, keep?: string): Promise<void> => {
    for (const name of await filesFor(hash)) {
      if (name === keep) continue
      await unlink(join(dir, name)).catch(() => undefined)
      await unlink(noteOf(name)).catch(() => undefined)
    }
  }

  const clear = async (hash: string, idx: Index): Promise<void> => {
    if (!idx[hash]) return
    const next = { ...idx }
    delete next[hash]
    await store(next)
    index = next
    await removeAll(hash)
  }

  // Moves the copy of `fromPath` (if any) to `toPath`. Caller holds the chain.
  const move = async (idx: Index, fromPath: string, toPath: string): Promise<void> => {
    const fromHash = recoveryPathHash(fromPath)
    const entry = idx[fromHash]
    const files = await filesFor(fromHash)
    const newest = entry?.file && files.includes(entry.file) ? entry.file : files.sort().at(-1)
    if (!newest) { if (entry) delete idx[fromHash]; return }
    const savedAt = entry?.savedAt ?? (await stat(join(dir, newest)).then((s) => s.mtimeMs, () => now()))
    const toHash = recoveryPathHash(toPath)
    if (toHash === fromHash) return
    const destination = await filesFor(toHash)
    if (destination.length) {
      // The destination can be vacant in the vault while still holding an earlier recovery copy.
      // Keep every complete copy as an offer before consuming either key.
      if (!options.preserveMoveCollision) throw new Error('Recovery move needs a place to keep both drafts')
      for (const name of [...destination, ...files]) {
        const text = await readFile(join(dir, name), 'utf8')
        await options.preserveMoveCollision(toPath, { text, savedAt: parseStamp(FILE.exec(name)![3]) })
      }
      const next = { ...idx }
      delete next[fromHash]
      delete next[toHash]
      await store(next)
      delete idx[fromHash]
      delete idx[toHash]
      await removeAll(fromHash)
      await removeAll(toHash)
      return
    }
    const file = `${slugOf(toPath)}-${toHash}-${stamp(savedAt)}-outline.md`
    // Not a whole-file replacement: move the existing recovery copy to its new path hash.
    await rename(join(dir, newest), join(dir, file))
    await unlink(noteOf(newest)).catch(() => undefined)
    await writeNote(file, toPath).catch((e) => console.error('[outline-recovery] note', e))
    await removeAll(fromHash)
    await removeAll(toHash, file)
    delete idx[fromHash]
    idx[toHash] = { path: toPath, file, savedAt }
  }

  return {
    preserveMerge: (realPath, snapshot, use) => serial(async () => {
      const hash = recoveryPathHash(realPath)
      const groups = await mergeArchives()
      const group = groups.get(hash) ?? []
      const last = lastMergeByTalk.get(hash)
      const previous = group.find(file => file.name === last) ?? group.sort(newestFirst)[0]
      const matches = async (name: string): Promise<boolean> => {
        try {
          const saved = JSON.parse(await readFile(join(mergeFolder, name), 'utf8'))
          return saved.outlinePath === realPath && saved.base === snapshot.base && saved.mine === snapshot.mine &&
            saved.disk === snapshot.disk && saved.draft === snapshot.draft
        } catch { return false }
      }
      let name: string
      if (previous && await matches(previous.name)) {
        name = previous.name
      } else {
        await mkdir(mergeFolder, { recursive: true, mode: 0o700 })
        const at = now()
        name = `${slugOf(realPath)}-${hash}-${stamp(at)}-${randomUUID()}.json`
        writeTextAtomic(join(mergeFolder, name), JSON.stringify({ outlinePath: realPath, savedAt: at, ...snapshot }), {
          mode: 0o600,
          createParent: false,
        })
        if (process.platform !== 'win32') {
          // Some filesystems refuse directory fsync (EINVAL/EBADF). The parent sync is best-effort.
          await (options.syncDirectory ?? (async (path: string) => {
            const parent = await open(path, 'r')
            try { await parent.sync() } finally { await parent.close() }
          }))(mergeFolder).catch(() => undefined)
        }
        group.push({ name, at })
        groups.set(hash, group)
      }
      lastMergeByTalk.set(hash, name)
      if (use) {
        const uses = archiveUses.get(name) ?? new Map()
        uses.set(use.owner, use.inUse)
        archiveUses.set(name, uses)
      }
      await pruneMerges(groups, name).catch(() => undefined)
      return join(mergeFolder, name)
    }),
    save: (realPath, text) => serial(async () => {
      const idx = await load()
      const at = now()
      const hash = recoveryPathHash(realPath)
      const file = `${slugOf(realPath)}-${hash}-${stamp(at)}-outline.md`
      const next = { ...idx, [hash]: { path: realPath, file, savedAt: at } }
      const writes: StagedWrite[] = []
      try {
        // Leave the previous copy and index intact if any of the three files cannot be staged.
        writes.push(stageTextAtomic(join(dir, file), text, { createParent: true }))
        writes.push(stageTextAtomic(noteOf(file), realPath, { createParent: false }))
        writes.push(stageTextAtomic(indexPath, JSON.stringify(next, null, 2), { createParent: false }))
        for (const write of writes) write.commit()
      } finally { for (const write of writes) write.discard() }
      index = next
      await removeAll(hash, file)
    }),
    clear: (realPath, after) => serial(async () => {
      if (after) await after
      await clear(recoveryPathHash(realPath), await load())
    }),
    take: (realPath, preserve) => serial(async () => {
      const idx = await load()
      const hash = recoveryPathHash(realPath)
      const entry = idx[hash]
      if (!entry) return
      const text = await readFile(join(dir, entry.file), 'utf8')
      await preserve({ text, savedAt: entry.savedAt })
      await clear(hash, idx)
    }),
    read: (realPath) => serial(async () => {
      await pruneMerges(await mergeArchives()).catch(() => undefined)
      const entry = (await load())[recoveryPathHash(realPath)]
      if (!entry) return null
      try { return { text: await readFile(join(dir, entry.file), 'utf8'), savedAt: entry.savedAt } } catch { return null }
    }),
    rekey: (from, to, opts = {}, after) => serial(async () => {
      if (after) await after
      const idx = await load()
      const pairs: Array<[string, string]> = []
      if (opts.under) {
        const root = from.endsWith(sep) ? from : from + sep
        // An entry stored without its path (rebuilt from the files) takes it from the copy's note.
        for (const [hash, entry] of Object.entries(idx)) if (!entry.path) entry.path = await readNote(entry.file, hash)
        for (const entry of Object.values(idx)) {
          if (entry.path && entry.path.startsWith(root)) pairs.push([entry.path, join(to, entry.path.slice(root.length))])
        }
      } else {
        pairs.push([from, to])
      }
      if (pairs.length === 0) return
      for (const [a, b] of pairs) await move(idx, a, b).catch((e) => console.error('[outline-recovery] rekey', e))
      await store(idx)
    }),
  }
}
