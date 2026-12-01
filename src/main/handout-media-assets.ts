import { createHash, randomBytes } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { IMAGE_STEPS, SLIM_TARGET_BYTES, slimImageFile } from './handout-slimming.ts'

const MEDIA_PART_BYTES = 8 * 1024 * 1024
const EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg.bin',
}
const sameFile = (a: Stats, b: Stats) => a.isFile() && a.dev === b.dev && a.ino === b.ino &&
  a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
type StagedMedia = { src: string; header?: Buffer }
const fileAt = async (path: string): Promise<Stats | undefined> => {
  try {
    const info = await lstat(path)
    return info.isFile() ? info : undefined
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

/** A publication owns this candidate folder. Its serial media writes share bounded buffers. */
export function createHandoutMediaStager(talkOutDir: string) {
  const dir = join(talkOutDir, 'slide-assets')
  const seen = new Map<string, Promise<StagedMedia>>()
  let ready: Promise<void> | undefined
  let queue: Promise<void> = Promise.resolve()
  async function initialise() {
    await mkdir(dir, { recursive: true })
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      // Only the stager's own temporary names. A killed worker can leave them between writes.
      if (entry.isFile() && /^\.tmp-[a-f0-9]{24}(?:-\d+|\.webp)?$/.test(entry.name)) {
        await rm(join(dir, entry.name), { force: true })
      }
    }
  }
  async function stage(path: string, mime: string, expected: Stats): Promise<StagedMedia> {
    const extension = EXTENSIONS[mime]
    if (!extension || !expected.size) throw new Error('Media is empty or has an unsupported type')
    await (ready ??= initialise())
    const prefix = join(dir, '.tmp-' + randomBytes(12).toString('hex'))
    const temps = new Set<string>()
    const input = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const assertCurrent = async () => {
      if (await realpath(path) !== path || !sameFile(await lstat(path), expected) || !sameFile(await input.stat(), expected)) {
        throw new Error('Media changed during staging')
      }
    }
    const svg = mime === 'image/svg+xml'
    const partBytes = svg ? Math.floor(MEDIA_PART_BYTES / 4) * 3 : MEDIA_PART_BYTES
    const buffer = Buffer.allocUnsafe(Math.min(partBytes, expected.size))
    async function visitBytes(visit: (bytes: Buffer, index: number) => void | Promise<void>) {
      for (let offset = 0, index = 0; offset < expected.size; index++) {
        const wanted = Math.min(buffer.length, expected.size - offset)
        let received = 0
        while (received < wanted) {
          const { bytesRead } = await input.read(buffer, received, wanted - received, offset + received)
          if (bytesRead === 0) throw new Error('Media ended early')
          received += bytesRead
        }
        await visit(buffer.subarray(0, received), index)
        offset += received
      }
    }
    async function temporary(path: string, bytes: Buffer | string, append = false) {
      if (append) return writeFile(path, bytes, { flag: 'a' })
      const file = await open(path, 'wx')
      temps.add(path)
      try { await file.writeFile(bytes) } finally { await file.close() }
    }
    try {
      await assertCurrent()
      // Derive the destination before writing so identical inputs never cause a duplicate copy,
      // even across aliases or when a candidate directory is reused.
      const hash = createHash('sha256')
      const raster = mime.startsWith('image/') && !svg
      let header: Buffer | undefined
      await visitBytes((bytes, index) => {
        hash.update(bytes)
        if (raster && index === 0) header = Buffer.from(bytes.subarray(0, 64 * 1024))
      })
      await assertCurrent()
      const id = hash.digest('hex').slice(0, 20)
      const stem = `${id}.${extension}`
      const result = (name: string): StagedMedia => ({ src: `slide-assets/${name}`, header })
      const oversize = expected.size > SLIM_TARGET_BYTES
      const split = oversize || svg
      if (!split) {
        if ((await fileAt(join(dir, stem)))?.size !== expected.size) {
          await visitBytes((bytes, index) => temporary(prefix, bytes, index > 0))
          await assertCurrent()
          await rename(prefix, join(dir, stem))
        }
        return result(stem)
      }
      const manifest = `${stem}.media.json`
      const count = Math.ceil(expected.size / partBytes)
      const parts = Array.from({ length: count }, (_, index) => `${stem}.part-${index}.bin`)
      const manifestText = JSON.stringify({ type: mime, parts, ...(svg ? { encoding: 'base64' } : {}) })
      const manifestPath = join(dir, manifest)
      if ((await fileAt(manifestPath))?.size === Buffer.byteLength(manifestText) && await readFile(manifestPath, 'utf8') === manifestText) {
        const sizes = await Promise.all(parts.map(async (part, index) => {
          const size = Math.min(partBytes, expected.size - index * partBytes)
          return (await fileAt(join(dir, part)))?.size === (svg ? Math.ceil(size / 3) * 4 : size)
        }))
        if (sizes.every(Boolean)) return result(manifest)
      }
      if (oversize && raster) {
        const webp = `${id}.webp`
        const prior = await fileAt(join(dir, webp))
        if (prior && prior.size > 0 && prior.size <= SLIM_TARGET_BYTES) return result(webp)
        // The private, verified copy lets sharp decode from disk without reopening an asset path
        // that could have been swapped after the compiler's containment check.
        await visitBytes((bytes, index) => temporary(prefix, bytes, index > 0))
        await assertCurrent()
        const compressed = `${prefix}.webp`
        temps.add(compressed)
        for (const step of IMAGE_STEPS) {
          if (await slimImageFile(prefix, compressed, step)) {
            await rename(compressed, join(dir, webp))
            return result(webp)
          }
        }
        // Some animated or damaged images cannot be made small enough. Preserve their bytes.
      }
      // The hosted SVG parts contain no executable markup even if served with the wrong
      // Content-Type. The handout reconstructs a data: image URL with an opaque origin.
      await visitBytes((bytes, index) => temporary(`${prefix}-${index}`, svg ? bytes.toString('base64') : bytes))
      await assertCurrent()
      for (const [index, part] of parts.entries()) await rename(`${prefix}-${index}`, join(dir, part))
      await temporary(`${prefix}-${parts.length}`, manifestText)
      await rename(`${prefix}-${parts.length}`, manifestPath)
      return result(manifest)
    } finally {
      await input.close()
      await Promise.all([...temps].map(temp => rm(temp, { force: true })))
    }
  }
  return (path: string, mime: string, expected: Stats): Promise<StagedMedia> => {
    if (mime === 'video/x-m4v') mime = 'video/mp4'
    const key = JSON.stringify([path, mime, expected.dev, expected.ino, expected.size, expected.mtimeMs, expected.ctimeMs])
    const existing = seen.get(key)
    if (existing) return existing
    const result = queue.then(() => stage(path, mime, expected))
    queue = result.then(() => undefined, () => undefined)
    seen.set(key, result)
    return result
  }
}
