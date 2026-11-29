import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { basename, isAbsolute, join, sep } from 'node:path'
import { normalizePositions } from '../shared/outline-normalize.ts'
import type { OutlineRecoveryCopy, OutlineRecoveryOffer } from '../shared/outline-disk-change'
import { stageTextAtomic, writeJsonAtomic, writeTextAtomic, type StagedWrite } from './atomic-file.ts'
import { recoveryPathHash } from './outline-recovery.ts'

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

function removeFile(path: string): void {
  try { unlinkSync(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function list(folder: string) {
  try { return readdirSync(folder, { withFileTypes: true }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return []
  }
}

function readJson<T>(path: string): T | null {
  try { return lstatSync(path).isFile() ? JSON.parse(readFileSync(path, 'utf8')) as T : null }
  catch { return null }
}

const MOVE_STEPS = ['current', 'undo', 'versions', 'offers'] as const
type MoveStep = typeof MOVE_STEPS[number]
type JournalMove = { from: string; to: string; steps?: MoveStep[] }
type UndoRecord = { outlinePath?: string; docHash: string; history: unknown }
type FrozenDraft = OutlineRecoveryCopy & { outlinePath?: string; baseDiskHash?: string }

/** Recovery lives in userData. Synchronous store calls keep writes and acknowledgements
 *  from racing a compare-and-clear. */
export function createEditorJournal(dir: string, now: () => number = Date.now) {
  const history = join(dir, 'versions')
  const offeredRoot = join(dir, 'offered')
  const offeredFolder = (outlinePath: string) => join(offeredRoot, fileKey(outlinePath))
  const undoRoot = join(dir, 'moved-undo')
  const movesRoot = join(dir, 'moves')
  let lastSavedAt = 0

  function current(outlinePath: string): { copy: OutlineRecoveryCopy; note?: JournalNote } | null {
    const key = fileKey(outlinePath)
    const path = join(dir, `${key}.md`)
    try {
      const file = lstatSync(path)
      if (!file.isFile()) return null
      const text = readFileSync(path, 'utf8')
      let note: JournalNote | undefined
      // A crash between the two renames can leave an older note beside the new, complete text.
      const notePath = join(dir, `${key}.json`)
      try {
        if (lstatSync(notePath).isFile()) {
          const candidate = JSON.parse(readFileSync(notePath, 'utf8')) as JournalNote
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

  function pruneGroup(folder: string, at: number): void {
    const files = list(folder).flatMap(file => {
      const match = file.isFile() && VERSION.exec(file.name)
      return match ? [{ name: file.name, at: Number(match[1]) }] : []
    }).sort((a, b) => b.at - a.at)
    for (const [index, version] of files.entries()) {
      if (index >= MAX_VERSIONS || version.at < at - MAX_AGE) removeFile(join(folder, version.name))
    }
  }

  function discard(outlinePath: string): void {
    const key = fileKey(outlinePath)
    removeFile(join(dir, `${key}.md`))
    removeFile(join(dir, `${key}.json`))
  }

  function offerPaths(outlinePath: string): string[] {
    return list(offeredFolder(outlinePath)).flatMap(file => {
      const id = file.name.slice(0, -5)
      return file.isFile() && file.name.endsWith('.json') && OFFER_ID.test(id) ? [id] : []
    }).sort()
  }

  function readOffer(folder: string, id: string): FrozenDraft | null {
    const draft = readJson<FrozenDraft>(join(folder, id + '.json'))
    return draft && typeof draft.text === 'string' && Number.isFinite(draft.savedAt) &&
      id.endsWith('-' + editorTextHash(draft.text)) ? draft : null
  }

  function freeze(outlinePath: string, copy: OutlineRecoveryCopy, baseDiskHash?: string): void {
    const folder = offeredFolder(outlinePath)
    const hash = editorTextHash(copy.text)
    if (offerPaths(outlinePath).some(id => id.endsWith('-' + hash) && readOffer(folder, id))) return
    // Establish ownership before any offer can land. Each offer can also identify its folder
    // if the owner note goes missing. Ordinary journal rotation cannot touch these snapshots.
    writeJsonAtomic(join(folder, OWNER), { outlinePath }, { mode: 0o600 })
    writeJsonAtomic(join(folder, `${Math.trunc(copy.savedAt)}-${hash}.json`), { ...copy, outlinePath, baseDiskHash }, { mode: 0o600 })
  }

  function pendingMoves(): Array<{ file: string; pairs: JournalMove[] }> {
    return list(movesRoot).filter(entry => entry.isFile() && MOVE.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
        const file = join(movesRoot, entry.name)
        const pairs = readJson<JournalMove[]>(file)
        return Array.isArray(pairs) && pairs.every(pair => typeof pair?.from === 'string' &&
          typeof pair?.to === 'string' && pair.from !== pair.to &&
          (pair.steps === undefined || Array.isArray(pair.steps) && pair.steps.every(step => MOVE_STEPS.includes(step))))
          ? [{ file, pairs }] : []
      })
  }

  function pathsWithPendingOffers(outlinePath: string): string[] {
    const paths = new Set([outlinePath])
    // A split offer remains reachable at the destination even while its file cannot move.
    for (const { pairs } of pendingMoves().reverse()) {
      for (const { from, to, steps } of pairs) {
        if (paths.has(to) && (!steps || steps.includes('offers'))) paths.add(from)
      }
    }
    return [...paths]
  }

  function readUndoRecord(path: string): UndoRecord | null {
    const record = readJson<UndoRecord>(path)
    return record && typeof record.docHash === 'string' && /^[a-f0-9]{64}$/.test(record.docHash) ? record : null
  }

  function migrateCurrent(from: string, to: string): void {
    const entry = current(from)
    if (!entry) return
    const target = current(to)
    if (!entry.note || target) {
      if (!target || entry.copy.text !== target.copy.text || entry.note?.baseDiskHash !== target.note?.baseDiskHash) {
        freeze(to, entry.copy, entry.note?.baseDiskHash)
      }
    } else {
      // If interrupted here, the source Markdown still exists. The note on its own
      // cannot make the destination look like a new draft.
      const key = fileKey(to)
      writeJsonAtomic(join(dir, key + '.json'), { ...entry.note, outlinePath: to }, { mode: 0o600 })
      writeTextAtomic(join(dir, key + '.md'), entry.copy.text, { mode: 0o600 })
    }
    discard(from)
  }

  function migrateUndo(from: string, to: string): void {
    const oldKey = fileKey(from), newKey = fileKey(to)
    const destination = join(dir, newKey + '.undo.json')
    const movedUndo = join(undoRoot, oldKey)
    const files = [join(dir, oldKey + '.undo.json'), ...list(movedUndo)
      .filter(file => file.isFile() && HASH_JSON.test(file.name)).map(file => join(movedUndo, file.name))]
    for (const path of files) {
      const record = readUndoRecord(path)
      if (!record) continue
      const primary = readUndoRecord(destination)
      const target = primary ? join(undoRoot, newKey, record.docHash + '.json') : destination
      // Keep the destination's undo stack if its document matches. For different
      // documents, retain both histories and select only a match for the loaded text.
      if (primary?.docHash !== record.docHash && !readUndoRecord(target)) {
        writeJsonAtomic(target, { ...record, outlinePath: to }, { mode: 0o600 })
      }
      removeFile(path)
    }
  }

  function migrateVersions(from: string, to: string): void {
    const source = join(history, fileKey(from)), destination = join(history, fileKey(to))
    for (const file of list(source)) {
      if (!file.isFile() || !VERSION.test(file.name)) continue
      const path = join(source, file.name)
      const version = readJson<JournalNote & { text: string }>(path)
      if (!version || typeof version.text !== 'string') continue
      writeJsonAtomic(join(destination, file.name), { ...version, outlinePath: to }, { mode: 0o600 })
      removeFile(path)
    }
  }

  function migrateOffers(from: string, to: string): void {
    const source = offeredFolder(from), destination = offeredFolder(to)
    const ids = offerPaths(from)
    if (!ids.length) return
    writeJsonAtomic(join(destination, OWNER), { outlinePath: to }, { mode: 0o600 })
    let failure: unknown
    for (const id of ids) {
      const draft = readOffer(source, id)
      if (!draft) continue // Leave malformed data in place.
      try {
        if (!readOffer(destination, id)) {
          writeJsonAtomic(join(destination, id + '.json'), { ...draft, outlinePath: to }, { mode: 0o600 })
        }
        removeFile(join(source, id + '.json'))
      } catch (error) {
        failure ??= error
      }
    }
    if (!offerPaths(from).length) removeFile(join(source, OWNER))
    if (failure) throw failure
  }

  function resumeMoves(): void {
    const migrations = { current: migrateCurrent, undo: migrateUndo, versions: migrateVersions, offers: migrateOffers }
    for (const { file, pairs } of pendingMoves()) {
      const remaining: JournalMove[] = []
      let failure: unknown
      for (const { from, to, steps = MOVE_STEPS } of pairs) {
        const failed: MoveStep[] = []
        for (const step of steps) {
          try { migrations[step](from, to) } catch (error) {
            failed.push(step)
            failure ??= error
          }
        }
        if (failed.length) remaining.push({ from, to, steps: failed })
      }
      // Retain unfinished work only. A retry must not fetch fresh mutable drafts
      // from a path whose previous drafts have already moved.
      if (failure) {
        writeJsonAtomic(file, remaining, { mode: 0o600 })
        throw failure
      }
      removeFile(file)
    }
  }

  function findMovedPaths(from: string, to: string, pending: JournalMove[]): string[] {
    const paths = new Set(pending.map(pair => pair.to))
    const unresolved = new Set<string>()
    const owned = new Set<string>()
    const collect = (key: string, files: string[]): void => {
      if (!VERSION_GROUP.test(key)) return
      unresolved.add(key)
      for (const file of files) {
        const path = readJson<{ outlinePath?: string }>(file)?.outlinePath
        if (typeof path !== 'string' || !isAbsolute(path) || fileKey(path) !== key) continue
        owned.add(key)
        paths.add(path)
        break
      }
    }
    for (const file of list(dir)) {
      if (!file.isFile()) continue
      const key = file.name.replace(/(?:\.undo)?\.json$|\.md$/, '')
      collect(key, file.name.endsWith('.json') ? [join(dir, file.name)] : [])
    }
    for (const [root, match] of [
      [offeredRoot, (name: string) => name.endsWith('.json') && OFFER_ID.test(name.slice(0, -5))],
      [history, (name: string) => VERSION.test(name)],
      [undoRoot, (name: string) => HASH_JSON.test(name)],
    ] as const) {
      for (const group of list(root)) {
        if (!group.isDirectory() || !VERSION_GROUP.test(group.name)) continue
        const folder = join(root, group.name)
        const records = list(folder).filter(file => file.isFile() && match(file.name))
        if (records.length) collect(group.name, [join(folder, OWNER), ...records.map(file => join(folder, file.name))])
      }
    }
    for (const key of owned) unresolved.delete(key)
    // Legacy undo and interrupted first writes may have only a hashed filename.
    // Match them against the files that actually moved, without following links.
    const findLegacy = (folder: string): void => {
      if (!unresolved.size) return
      for (const file of list(folder)) {
        const path = join(folder, file.name)
        if (file.isDirectory()) findLegacy(path)
        else if (file.isFile() && /\.md$/i.test(file.name)) {
          const previous = from + path.slice(to.length)
          if (unresolved.delete(fileKey(previous))) paths.add(previous)
        }
      }
    }
    findLegacy(to)
    return [...paths].filter(path => path.startsWith(from + sep))
  }

  function rekey(from: string, to: string, opts: { under?: boolean } = {}): void {
    if (from === to) return
    const pending = pendingMoves()
    const paths = opts.under ? findMovedPaths(from, to, pending.flatMap(move => move.pairs)) : [from]
    if (paths.length) {
      const last = pending.at(-1)
      const previousTime = last ? Number(basename(last.file).slice(0, 16)) : 0
      const at = String(Math.trunc(Math.max(now(), previousTime + 1))).padStart(16, '0')
      const pairs = paths.map(path => ({ from: path, to: to + path.slice(from.length) }))
      writeJsonAtomic(join(movesRoot, `${at}-${randomUUID()}.json`), pairs, { mode: 0o600 })
    }
    resumeMoves()
  }

  function save(source: JournalSource, text: string): void {
    const key = fileKey(source.outlinePath)
    const savedAt = lastSavedAt = Math.max(now(), lastSavedAt + 1)
    const note: JournalNote = { ...source, savedAt, textHash: editorTextHash(text) }
    const folder = join(history, key)
    const files: StagedWrite[] = []
    try {
      files.push(stageTextAtomic(join(dir, `${key}.md`), text, { mode: 0o600 }))
      files.push(stageTextAtomic(join(dir, `${key}.json`), JSON.stringify(note), { mode: 0o600 }))
      files.push(stageTextAtomic(join(folder, `${savedAt}-${randomUUID()}.json`), JSON.stringify({ ...note, text }), { mode: 0o600 }))
      for (const file of files) file.commit()
    } finally {
      for (const file of files) file.discard()
    }
    pruneGroup(folder, now())
  }

  return {
    freeze,
    freezeCurrent(outlinePath: string, equivalent: (text: string) => boolean): void {
      const entry = current(outlinePath)
      if (!entry) return
      if (!equivalent(entry.copy.text)) freeze(outlinePath, entry.copy, entry.note?.baseDiskHash)
      discard(outlinePath)
    },
    offered(outlinePath: string, diskHash: string, id?: string): OutlineRecoveryOffer | null {
      if (id !== undefined && !OFFER_ID.test(id)) return null
      const paths = pathsWithPendingOffers(outlinePath)
      const ids = id === undefined ? [...new Set(paths.flatMap(offerPaths))]
        .sort((a, b) => Number(a.split('-')[0]) - Number(b.split('-')[0])) : [id]
      for (const key of ids) {
        for (const path of paths) {
          const draft = readOffer(offeredFolder(path), key)
          if (!draft) continue
          const { text, savedAt, baseDiskHash } = draft
          return { text, savedAt, baseDiskHash, id: key, canRestore: !!baseDiskHash && baseDiskHash === diskHash }
        }
      }
      return null
    },
    dismissOffer(outlinePath: string, id: string): boolean {
      if (!OFFER_ID.test(id)) return false
      for (const path of pathsWithPendingOffers(outlinePath)) {
        const folder = offeredFolder(path)
        if (readOffer(folder, id)) removeFile(join(folder, id + '.json'))
      }
      return true
    },
    save,
    rekey,
    resumeMoves,
    read(outlinePath: string, fileMtime = -Infinity, fileHash?: string): OutlineRecoveryCopy | null {
      const entry = current(outlinePath)
      if (!entry) return null
      if (entry.copy.savedAt > fileMtime || (fileHash && entry.note?.acknowledgedDiskHash === fileHash)) return entry.copy
      return null
    },
    acknowledge(outlinePath: string, savedText: string, submittedText = savedText): void {
      const entry = current(outlinePath)
      if (entry && (entry.copy.text === savedText || entry.copy.text === submittedText ||
          normalizePositions(entry.copy.text) === submittedText)) discard(outlinePath)
      else if (entry?.note) {
        // A save started before these edits may finish afterwards and give the file a newer mtime.
        writeJsonAtomic(join(dir, `${fileKey(outlinePath)}.json`), {
          ...entry.note, acknowledgedDiskHash: editorTextHash(savedText)
        }, { mode: 0o600 })
      }
    },
    discard,
    saveUndo(outlinePath: string, text: string, history: unknown): void {
      writeJsonAtomic(join(dir, `${fileKey(outlinePath)}.undo.json`), {
        outlinePath, docHash: editorTextHash(text), history,
      }, { mode: 0o600 })
    },
    readUndo(outlinePath: string, loadedText: string): unknown {
      const key = fileKey(outlinePath)
      const hash = editorTextHash(loadedText)
      const primary = readUndoRecord(join(dir, key + '.undo.json'))
      if (primary?.docHash === hash) return primary.history ?? null
      const moved = readUndoRecord(join(undoRoot, key, hash + '.json'))
      return moved?.docHash === hash ? moved.history ?? null : null
    },
    prune(): void {
      const at = now()
      for (const group of list(history)) {
        if (group.isDirectory() && VERSION_GROUP.test(group.name)) pruneGroup(join(history, group.name), at)
      }
    }
  }
}
