import { createHash, randomBytes } from 'node:crypto'
import { lstat, open, readdir, rename, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'

const WRITE_INTERVAL_MS = 30_000

/** An interrupted atomic write can leave a temp file in the app's own profile. */
export async function sweepStaleSearchIndexTemps(file: string, now = Date.now()): Promise<void> {
  const dir = dirname(file)
  const prefix = basename(file) + '.'
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isFile() || !entry.name.startsWith(prefix) || !/^[a-z0-9-]+\.tmp$/i.test(entry.name.slice(prefix.length))) continue
    const path = join(dir, entry.name)
    const info = await lstat(path).catch(() => null)
    if (info?.isFile() && now - info.mtimeMs >= 60_000) await unlink(path).catch(() => {})
  }
}

/** Keep the existing JSON format and encode one talk at a time. */
function* jsonParts(entries: ReadonlyArray<readonly [string, unknown]>): Generator<string> {
  yield '{'
  for (let index = 0; index < entries.length; index += 1) {
    const [path, entry] = entries[index]
    yield (index ? ',' : '') + JSON.stringify(path) + ':' + JSON.stringify(entry)
  }
  yield '}'
}

export function createSearchIndexPersistence(
  file: () => string,
  index: () => ReadonlyMap<string, unknown>,
  options: { intervalMs?: number; onError?: (error: unknown) => void } = {}
) {
  const interval = options.intervalMs ?? WRITE_INTERVAL_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastStart: number | undefined
  let written: string | undefined
  let changed = false
  let running: Promise<void> | undefined

  async function persist(): Promise<void> {
    const entries = [...index()]
    const hash = createHash('sha256')
    for (const part of jsonParts(entries)) {
      hash.update(part)
      await setImmediate()
    }
    if (hash.digest('hex') === written) return
    const destination = file()
    const temporary = destination + '.' + randomBytes(6).toString('hex') + '.tmp'
    const handle = await open(temporary, 'wx')
    try {
      const saved = createHash('sha256')
      try {
        for (const part of jsonParts(entries)) {
          const bytes = Buffer.from(part)
          saved.update(bytes)
          for (let offset = 0; offset < bytes.length;) {
            const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset)
            if (!bytesWritten) throw new Error('The search index write made no progress.')
            offset += bytesWritten
          }
        }
      } finally {
        await handle.close()
      }
      await rename(temporary, destination)
      written = saved.digest('hex')
    } finally {
      await unlink(temporary).catch(() => {})
    }
  }

  function arm(): void {
    if (timer || running || !changed) return
    const delay = lastStart === undefined ? interval : Math.max(0, interval - (Date.now() - lastStart))
    timer = setTimeout(() => {
      timer = undefined
      void startWrite()
    }, delay)
    timer.unref()
  }

  function startWrite(): Promise<void> {
    if (running) return running
    lastStart = Date.now()
    changed = false
    running = persist().catch(error => {
      changed = true
      options.onError?.(error)
    }).finally(() => { running = undefined; arm() })
    return running
  }

  function cancelTimer(): void {
    clearTimeout(timer)
    timer = undefined
  }

  return {
    loaded: (json: string) => { written = createHash('sha256').update(json).digest('hex') },
    schedule: () => { changed = true; arm() },
    flush(): Promise<void> | undefined {
      cancelTimer()
      if (!running) return changed ? startWrite() : undefined
      return running.then(() => {
        cancelTimer()
        if (changed) return startWrite()
      })
    }
  }
}
