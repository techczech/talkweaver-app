import { watch } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Count sampled bytes written, including successive versions and renames. A file
 * rewritten multiple times between filesystem samples can be coalesced by the OS. */
export async function monitorProfileWrites(profile, temp) {
  const seen = new Set()
  const searchVersions = new Set()
  const totals = { profileBytes: 0, previewBytes: 0, tempPreviewBytes: 0, peakPreviewFiles: 0, layoutPictureWrites: 0, searchWrites: 0 }
  let priming = true
  let running
  let stopped = false
  async function walk(dir, prefix, count, flat = false) {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name)
      const relative = prefix + entry.name
      if (entry.isDirectory() && !flat) await walk(path, relative + '/', count)
      if (!entry.isFile() || (flat && !/^talk-weaver-thumb-.*\.html$/.test(entry.name))) continue
      const info = await stat(path, { bigint: true }).catch(() => null)
      if (!info) continue
      // Count a temp-write followed by an atomic rename as a single write.
      const identity = [info.dev, info.ino, info.size, info.mtimeNs].join(':')
      const fresh = !seen.has(identity)
      seen.add(identity)
      count(relative, Number(info.size), fresh && !priming, identity)
    }
  }
  function sample() {
    if (running) return running
    running = (async () => {
      let files = 0
      await walk(profile, '', (path, size, fresh, identity) => {
        if (fresh) totals.profileBytes += size
        if (path.startsWith('preview-variants/') && path.endsWith('.html')) {
          files += 1
          if (fresh) totals.previewBytes += size
        }
        if (fresh && path.startsWith('thumb-cache-') && /\/layout-[^/]+\.png(?:\.[^/]+\.tmp)?$/.test(path)) totals.layoutPictureWrites += 1
        if (path === 'search-index.json' && !searchVersions.has(identity)) {
          searchVersions.add(identity)
          if (!priming) totals.searchWrites += 1
        }
      })
      totals.peakPreviewFiles = Math.max(totals.peakPreviewFiles, files)
      await walk(temp, '', (_path, size, fresh) => { if (fresh) totals.tempPreviewBytes += size }, true)
    })().finally(() => { running = undefined })
    return running
  }
  await sample()
  totals.peakPreviewFiles = 0
  priming = false
  const watchers = [watch(profile, { recursive: true }, sample), watch(temp, sample)]
  const timer = setInterval(sample, 125).unref()
  return async () => {
    if (stopped) return totals
    stopped = true
    clearInterval(timer)
    for (const watcher of watchers) watcher.close()
    await running
    await sample()
    return totals
  }
}
