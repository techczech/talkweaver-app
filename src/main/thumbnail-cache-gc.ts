// Garbage collection for superseded thumbnail-cache namespaces.
//
// Every compiler change opens a new `thumb-cache-v8-<tag>` namespace under userData and the
// old ones are never read again (thumbCacheRoot() is fixed per session). A long-lived profile
// accumulated 56 namespaces / 52 GB of orphaned PNGs (2026-09-15). This sweep removes them.
//
// Safety rules:
//   - never touch the LIVE namespace (the tag this session renders into);
//   - never touch a namespace with recent activity (its own mtime or any talk dir's mtime within
//     `graceMs`) — another build sharing the profile (a dev checkout beside the installed app) may
//     still be rendering into it, and thrashing two caches is worse than keeping one for a week;
//   - only names shaped like a cache namespace are candidates; nothing else in userData is read;
//   - one async fs op in flight at a time, so a sweep over hundreds of thousands of files never
//     blocks the main thread (the old startup sweeps beachballed the app — see index.ts).
// Files and bytes are counted as they are unlinked, so the report costs no second pass.

import { promises as fsp } from 'fs'
import { join } from 'path'

const NAMESPACE_RE = /^thumb-cache-v\d+(?:-[0-9a-z]+)?$/

export interface ThumbCacheSweepOptions {
  /** Keep any namespace whose newest activity is within this window. Default 7 days. */
  graceMs?: number
  now?: number
  log?: (message: string) => void
}

export interface RemovedNamespace { name: string; files: number; bytes: number }
export interface KeptNamespace { name: string; reason: 'live' | 'recent' }
export interface ThumbCacheSweepReport { removed: RemovedNamespace[]; kept: KeptNamespace[] }

const DAY_MS = 24 * 60 * 60 * 1000

/** Newest mtime of the namespace dir itself or any of its talk dirs: its immediate children, and
 *  the per-vault talk dirs under `@vaults/<vaultId>/` (thumb-cache-dirs.ts). */
async function newestActivityMs(dir: string, depth = 0): Promise<number> {
  let newest = 0
  try {
    const own = await fsp.lstat(dir)
    if (own.isSymbolicLink() || !own.isDirectory()) return 0
    newest = own.mtimeMs
    for (const name of await fsp.readdir(dir)) {
      const child = join(dir, name)
      let entry: import('fs').Stats
      try { entry = await fsp.lstat(child) } catch { continue }
      if (entry.isSymbolicLink()) continue
      newest = Math.max(newest, entry.mtimeMs)
      // depth 0: `@vaults` → its vault dirs (depth 1) → their talk dirs.
      if (entry.isDirectory() && ((depth === 0 && name === '@vaults') || depth === 1)) {
        newest = Math.max(newest, await newestActivityMs(child, depth + 1))
      }
    }
  } catch { /* vanished */ }
  return newest
}

/** Remove a tree one entry at a time, counting what went. Links are unlinked, never traversed.
 * Same-user replacement between lstat and the next operation remains an accepted race. */
async function removeTreeCounting(dir: string, tally: { files: number; bytes: number }): Promise<void> {
  let entries: string[]
  try {
    const entry = await fsp.lstat(dir)
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      await fsp.unlink(dir) // unlink this entry, never descend into a link's target
      tally.files += 1
      tally.bytes += entry.size
      return
    }
    entries = await fsp.readdir(dir)
  } catch {
    return
  }
  for (const entry of entries) {
    await removeTreeCounting(join(dir, entry), tally)
  }
  try { await fsp.rmdir(dir) } catch { /* non-empty because of an unremovable child; leave it */ }
}

export async function sweepOrphanedThumbCaches(
  userDataDir: string,
  liveNamespace: string,
  opts: ThumbCacheSweepOptions = {}
): Promise<ThumbCacheSweepReport> {
  const graceMs = opts.graceMs ?? 7 * DAY_MS
  const now = opts.now ?? Date.now()
  const log = opts.log ?? (() => {})
  const report: ThumbCacheSweepReport = { removed: [], kept: [] }
  if (!NAMESPACE_RE.test(liveNamespace) || liveNamespace.endsWith('-base')) return report
  let names: string[]
  try {
    if (!(await fsp.lstat(userDataDir)).isDirectory()) return report
    names = await fsp.readdir(userDataDir)
  } catch {
    return report
  }
  for (const name of names.filter((n) => NAMESPACE_RE.test(n)).sort()) {
    const dir = join(userDataDir, name)
    try {
      const entry = await fsp.lstat(dir)
      if (entry.isSymbolicLink() || !entry.isDirectory()) {
        log(`[thumbnails] skipped unsafe cache namespace ${name}`)
        continue
      }
    } catch { continue }
    if (name === liveNamespace) { report.kept.push({ name, reason: 'live' }); continue }
    if (graceMs > 0 && now - await newestActivityMs(dir) < graceMs) {
      report.kept.push({ name, reason: 'recent' })
      continue
    }
    const tally = { files: 0, bytes: 0 }
    await removeTreeCounting(dir, tally)
    report.removed.push({ name, ...tally })
    log(`[thumbnails] removed orphaned cache ${name}: ${tally.files} files, ${(tally.bytes / 1e6).toFixed(1)} MB`)
  }
  const totalBytes = report.removed.reduce((s, r) => s + r.bytes, 0)
  log(`[thumbnails] cache sweep: removed ${report.removed.length} namespaces (${(totalBytes / 1e9).toFixed(2)} GB), kept ${report.kept.length} (live: ${liveNamespace})`)
  return report
}
