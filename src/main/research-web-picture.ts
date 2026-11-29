import { session } from 'electron'
import { createEmbedPreviewQueue } from './embed-preview-queue'
import { containCaptureSession } from './capture-network'
import { hardenLivePageSession, type LivePageSession } from './live-page-host'
import { parseLivePageUrl } from './live-page-policy'

const MAX_BYTES = 8 * 1024 * 1024

const CACHE_BYTES = 16 * 1024 * 1024
const CACHE_ENTRIES = 24
const cache = new Map<string, { data: string | null; expires: number }>()
const pending = new Map<string, Promise<string | null>>()
let previewSession: Electron.Session | undefined
let cachedBytes = 0

function createPictureSession(): Electron.Session {
  const isolated = session.fromPartition('tw-research-picture', { cache: false })
  hardenLivePageSession(isolated as unknown as LivePageSession, { allowance: new Set(), userAgent: isolated.getUserAgent() })
  return isolated
}

/** One reusable, memory-only session, used by one request at a time. */
async function fetchPicture(url: string, signal: AbortSignal): Promise<string | null> {
  const isolated = previewSession ??= createPictureSession()
  let release: (() => void) | undefined
  try {
    release = await containCaptureSession(isolated)
    const response = await isolated.fetch(url, { credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]) })
    const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
    const reader = response.body?.getReader()
    if (!reader) return null
    try {
      if (!response.ok || !type || !/^image\/(?:png|jpeg|gif|webp|avif)$/.test(type)) return null
      let length = 0
      const chunks: Uint8Array[] = []
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        length += value.byteLength
        if (length > MAX_BYTES) return null
        chunks.push(value)
      }
      return length ? `data:${type};base64,${Buffer.concat(chunks).toString('base64')}` : null
    } finally { await reader.cancel().catch(() => {}) }
  } catch { return null }
  finally {
    try {
      await isolated.closeAllConnections().catch(() => {})
      await Promise.allSettled([isolated.clearStorageData(), isolated.clearCache()])
    } finally { release?.() }
  }
}

const enqueue = createEmbedPreviewQueue(fetchPicture, 12)

export function researchWebPicture(raw: string): Promise<string | null> {
  const url = parseLivePageUrl(raw)
  if (!url) return Promise.resolve(null)
  const key = url.href
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    if (hit.expires > Date.now()) {
      cache.set(key, hit)
      return Promise.resolve(hit.data)
    }
    cachedBytes -= hit.data?.length ?? 0
  }
  const current = pending.get(key)
  if (current) return current
  if (pending.size >= 12) return Promise.resolve(null)
  const job = enqueue(key).then(data => {
    cache.set(key, { data, expires: Date.now() + (data ? 5 * 60_000 : 15_000) })
    cachedBytes += data?.length ?? 0
    while (cache.size > CACHE_ENTRIES || cachedBytes > CACHE_BYTES) {
      const first = cache.keys().next().value!
      cachedBytes -= cache.get(first)?.data?.length ?? 0
      cache.delete(first)
    }
    return data
  }).finally(() => pending.delete(key))
  pending.set(key, job)
  return job
}
