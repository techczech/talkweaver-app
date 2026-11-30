// Remote authoring previews are pixels, never a remote frame in the editor's session.
// The actual interactive page remains in live-page-host's isolated view (Capture embed / Present).
import { app, BrowserWindow, session, type NativeImage } from 'electron'
import { randomUUID } from 'node:crypto'
import { hardenLivePageSession, livePageWebPreferences, registerLivePageContents, type LivePageSession } from './live-page-host'
import { createEmbedPreviewQueue } from './embed-preview-queue'
import { replaceRemoteEmbedFrames } from './embed-preview-policy'
import { containCaptureSession, containCaptureContents, captureNetworkReady } from './capture-network'
import { parseLivePageUrl, testLoopbackAllowance } from './live-page-policy'
import { authoringRendererAllowed, markHiddenRenderer } from './window-kinds'
import { testNetworkOverride } from './test-network-startup'

const cache = new Map<string, { image: string | null; expires: number }>()
const enqueueCapture = createEmbedPreviewQueue(capturePreviewPage, 8)
const viewport = { w: 1280, h: 720, zoom: 1 }

type PageArtwork = { image: NativeImage; currentUrl: string; viewport: typeof viewport }

/** Full viewport from the same isolated capture used for authoring previews. */
export const captureResearchPageArtwork = enqueueCapture

async function capturePreviewPage(url: string, signal: AbortSignal): Promise<PageArtwork | null> {
  if (signal.aborted || !authoringRendererAllowed('embed-preview-artwork')) return null
  const allowance = testLoopbackAllowance({ isPackaged: app.isPackaged, e2e: process.env.TW_E2E === '1', value: testNetworkOverride('TW_E2E_LIVE_PAGE_ALLOW') })
  if (!parseLivePageUrl(url, allowance)) return null
  const isolated = session.fromPartition(`tw-embed-preview:${randomUUID()}`)
  hardenLivePageSession(isolated as unknown as LivePageSession, { allowance, userAgent: isolated.getUserAgent() })
  const win = new BrowserWindow({ show: false, width: viewport.w, height: viewport.h, useContentSize: true,
    webPreferences: livePageWebPreferences(isolated, false) })
  markHiddenRenderer(win, 'embed-preview-artwork')
  const unregister = registerLivePageContents(win.webContents.id)
  win.webContents.setAudioMuted(true)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('will-frame-navigate', event => { if (!event.isMainFrame) event.preventDefault() })
  win.webContents.on('will-redirect', event => { if (!parseLivePageUrl(event.url, allowance)) event.preventDefault() })
  win.webContents.on('will-prevent-unload', event => event.preventDefault())
  let stop: (() => void) | undefined
  const cancelled = new Promise<null>(resolve => {
    stop = () => { if (!win.isDestroyed()) win.destroy(); resolve(null) }
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let releaseProxy: (() => void) | undefined
  try {
    return await Promise.race([
      cancelled,
      (async () => {
        releaseProxy = await containCaptureSession(isolated, { testAllowance: allowance })
        if (win.isDestroyed()) { releaseProxy(); return null }
        await containCaptureContents(win.webContents)
        if (signal.aborted) return null
        await win.loadURL(url)
        await new Promise(resolve => setTimeout(resolve, 700))
        if (win.isDestroyed() || !await captureNetworkReady(win.webContents)) return null
        const currentUrl = win.webContents.getURL()
        if (!parseLivePageUrl(currentUrl, allowance)) return null
        const image = await win.webContents.capturePage()
        return image.isEmpty() || win.webContents.getURL() !== currentUrl ? null : { image, currentUrl, viewport }
      })(),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 6000) })
    ])
  } catch { return null } finally {
    if (stop) signal.removeEventListener('abort', stop)
    if (timer) clearTimeout(timer)
    unregister()
    if (!win.isDestroyed()) win.destroy()
    releaseProxy?.()
    void Promise.allSettled([isolated.clearStorageData(), isolated.clearCache()])
  }
}

async function artwork(url: string, signal?: AbortSignal): Promise<string | null> {
  if (signal?.aborted) return null
  const hit = cache.get(url)
  if (hit && hit.expires > Date.now()) return hit.image
  const captured = await enqueueCapture(url, signal)
  if (signal?.aborted) return null
  let image = hit?.image ?? null
  try { if (captured) image = captured.image.resize({ width: 960 }).toDataURL() }
  catch { /* keep the previous preview */ }
  cache.delete(url)
  cache.set(url, { image, expires: Date.now() + (image ? 5 * 60_000 : 30_000) })
  while (cache.size > 24) cache.delete(cache.keys().next().value!)
  return image
}
export { artwork }

/** Remote artwork entry point shared by the focused preview and thumbnail renderer. */
export const withRemoteEmbedArtwork = (html: string, signal?: AbortSignal, shouldCancel?: () => boolean): Promise<string> =>
  replaceRemoteEmbedFrames(html, (url, captureSignal) => artwork(url, captureSignal), signal, shouldCancel)
