import { withRemoteEmbedArtwork } from './embed-preview-artwork'
import { containCaptureSession, containCaptureContents, captureNetworkReady } from './capture-network'
import { app, BrowserWindow, session } from 'electron'
import { hardenLivePageSession, livePageWebPreferences, type LivePageSession } from './live-page-host'
import { authoringRendererAllowed, helperWindowsAllowed, markHiddenRenderer } from './window-kinds'
import type { NativeImage } from 'electron'
import { basename, join } from 'path'
import { constants, existsSync, mkdirSync, writeFileSync } from 'fs'
import { access, open, rename, unlink, writeFile } from 'fs/promises'
import { createHash, randomBytes } from 'crypto'
import { htmlChunks, htmlResponse } from './html-response'
import { createThumbnailQueue } from './thumbnail-queue'
import { cleanThumbnailFocus, createCapturePlan } from './thumbnail-plan'
import { markSlidePreviewHtml, type EncodedEditorDeck } from '../shared/slide-preview'
import { regularVariantFile, usablePreviewVariant, type PreviewVariant } from './preview-variant'
import { pruneThumbnailArtwork, pruneThumbnailRevisions, thumbnailArtworkNamespace } from './thumbnail-artwork-prune'

import { measureLayoutPreview } from '../shared/layout-preview-measurement'
import type { LayoutPreviewCheck, LayoutPreviewEvidence } from '../shared/list-layout-suggestions'

export type ThumbnailDocument = { fullHtml: string; editorDeck?: never } | { fullHtml?: never; editorDeck: EncodedEditorDeck }

export type RenderThumbnailsOptions = {
  inspect?: { check: LayoutPreviewCheck; accepts: (evidence: LayoutPreviewEvidence) => boolean }
  /** A caller-owned staging folder must still have its original identity before each write. */
  beforeWrite?: () => void
  /** Video packages use the presentation step when capturing their stills. */
  authoring?: boolean
  /** A single design tile can request the resolved step count with its picture. */
  onRevealSteps?: (count: number) => void
  /** Legacy conservative preview hint. Kept for callers; live-widget identity hashes preserved HTML. */
  deckKey?: string
  /** SHA-256 of fullHtml when the worker has already marked it for authoring and checked for remote frames. */
  markedAuthoringKey?: string
  /** The deck already marked, hashed and written to a file where it was compiled (preview-variant.ts),
   *  made from THIS fullHtml. Given (and its file still there), the main process neither looks for
   *  remote pages (the variant exists only for a deck without any) nor marks, encodes, hashes or writes
   *  the deck: the window loads that file. */
  preview?: PreviewVariant
  /** Replaces obsolete pending renders from the same editor. */
  requestKey?: string
  /** A layout variant's render (the picker's and the Inspector's pictures of the slide): it starts only
   *  when no fresh normal render is pending. The editor strip can yield between captures. */
  background?: boolean
  /** Prune this talk after a complete current deck, or retain recent layout trial cards. */
  prune?: 'deck' | 'layout'
  reuseMatchingArtwork?: boolean
  /** Return data URLs for layout trials without touching the thumbnail directory. */
  memoryOnly?: boolean
  /** Talk Design samples can use the fast path for a static illustration. */
  illustration?: boolean
  /** The live editor strip can give a waiting layout variant a turn, then resume from cached pictures. */
  yieldToVariants?: boolean
  /** Asked between every two slides and before a picture is written; true stops the run at once (the
   *  prewarm's own reasons: presenting, memory, a closed vault). */
  shouldYield?: () => boolean
  /** Ordered slides — one per ProjectionRow, in presentation order. key is the cache key;
   *  layout (when a multi-part one) drives per-part sub-thumbnail capture. */
  slides: Array<{ key: string; cacheKey?: string; artworkHash?: string; layout?: string; index?: number }>
  /** Absolute directory to write PNGs into. Created if missing. */
  cacheDir: string
  /** Cached pictures first, then one completed slide (and its parts); never incomplete captures. */
  onProgress?: (pictures: Record<string, string>) => void
  /** A pause between two slides, in ms (the prewarm's pace, so the Mac stays responsive). Default: one
   *  turn of the event loop, as before. */
  paceMs?: number
} & ThumbnailDocument

// ADR-0022: per-part sub-thumbnails are captured ONLY for a CAROUSEL — a slide whose rendered
// content carries `.card-gallery[data-exclusive]` (stepped full-bleed sub-slides from #### cards or
// {carousel}). Each sub-slide is captured as its own full-frame thumbnail. The old layout-name
// PART_SELECTORS map (cards/columns/contrast/image-grid → many thumbnails) is retired: static
// multi-part layouts (columns, contrast, image-grid, cards-grid, gallery) now get exactly ONE
// thumbnail. The carousel marker on the active slide is the only trigger.
const CAROUSEL_SELECTOR = '.card-gallery[data-exclusive]'
const DECK_WIDTH = 1280
const DECK_HEIGHT = 720
const EXAMPLE_WIDTH = 480
const EXAMPLE_HEIGHT = 270

// Persistent hidden render window. Every edit pause used to spawn a fresh BrowserWindow (and
// tear it down) just to re-capture the one slide that changed — window creation plus a cold
// renderer per keystroke-pause. Keep ONE hidden window alive across calls, keyed by a hash of
// the loaded deck HTML so an unchanged deck (e.g. a manual refresh) skips the reload entirely.
// Idle-destroyed after a minute so a long-running app doesn't pin a multi-MB deck in memory.
let renderWin: BrowserWindow | null = null
let renderWinHtmlKey: string | null = null
let loadedIllustrationHead: string | null = null
let illustrationPixels = false
let renderDocument: { url: string; html: string | EncodedEditorDeck } | null = null
let renderWinIdleTimer: NodeJS.Timeout | null = null
// True while a render is using the window (the queue runs one at a time).
let rendering = false
// Calls are serialized: two overlapping runs would fight over the shared window's active slide.
const enqueueRender = createThumbnailQueue(renderThumbnailsSerialized)

const RENDER_WIN_IDLE_MS = 60_000

function destroyRenderWin(): void {
  if (renderWinIdleTimer) { clearTimeout(renderWinIdleTimer); renderWinIdleTimer = null }
  if (renderWin && !renderWin.isDestroyed()) renderWin.destroy()
  renderWin = null
  renderWinHtmlKey = null
  loadedIllustrationHead = null
  illustrationPixels = false
}

// Responsiveness (0.38.2): everything below that touches a whole deck or a whole picture is kept off
// the main process's thread or split into short steps, with a turn of the event loop between them. On
// a talk of 14 large photographs the old synchronous steps held the main process for up to 450 ms at a
// time (measured: preview marking 69 ms, the deck's hash 93 ms and its temp-file write 113 ms in one
// block; each slide's PNG encoding 230 ms) — the beachball after a talk opened or changed.
// A zero timeout, not setImmediate: an immediate can run before the event loop's timers and I/O get a turn.
const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

// Electron can leave load/capture/executeJavaScript pending when its window is destroyed.
// Retire that wait on the queue's existing cancellation signal, so a cancelled Quit's next
// render is not stuck behind a promise whose renderer no longer exists. No close/save deadline.
async function rendererWork<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const window = renderWin
  let abort = (): void => {}
  const cancelled = new Promise<never>((_, reject) => {
    // Live cancellation must still wait for renderer work to finish: reusing that window
    // early lets an old carousel/navigation mutate the next request. Only a dead window
    // can never finish its work and may release the queue immediately.
    abort = () => { if (!window || window.isDestroyed()) reject(new Error('Thumbnail renderer was destroyed')) }
    signal.addEventListener('abort', abort, { once: true })
    window?.once('closed', abort)
    abort()
  })
  try { return await Promise.race([work, cancelled]) }
  finally { signal.removeEventListener('abort', abort); window?.removeListener('closed', abort) }
}

async function deckKey(html: string): Promise<string> {
  const hash = createHash('sha256')
  let chunks = 0
  for (const chunk of htmlChunks(html)) {
    hash.update(chunk)
    if (++chunks % 8 === 0) await nextTurn()
  }
  return hash.digest('hex')
}

type Sharp = typeof import('sharp').default // sharp 0.35 types the module's named exports; the callable is `default`
let sharpModule: Sharp | null | undefined
function loadSharp(): Sharp | null {
  if (sharpModule !== undefined) return sharpModule
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    sharpModule = require('sharp') as Sharp
  } catch (error) {
    console.warn('[thumbnails] sharp could not be loaded; encoding pictures in this thread', error)
    sharpModule = null
  }
  return sharpModule
}

/**
 * A captured picture as PNG bytes, encoded off the main process's thread: the raw pixels are copied
 * out (toBitmap, a few ms) and `sharp` encodes them on its own threads. Electron's bitmap is BGRA, so
 * the red and blue channels are swapped back. If sharp is not there or the bitmap is not the size it
 * says, the picture is encoded here as before (toPNG), so a thumbnail is never lost to this.
 */
async function encodePng(img: NativeImage): Promise<Buffer> {
  const sharp = loadSharp()
  if (sharp) {
    try {
      const scaleFactor = img.getScaleFactors?.()[0] ?? 1
      const { width, height } = img.getSize(scaleFactor)
      const bitmap = img.toBitmap({ scaleFactor })
      if (width > 0 && height > 0 && bitmap.length === width * height * 4) {
        return await sharp(bitmap, { raw: { width, height, channels: 4 } })
          .recomb([[0, 0, 1], [0, 1, 0], [1, 0, 0]])
          .png()
          .toBuffer()
      }
    } catch (error) {
      console.warn('[thumbnails] off-thread PNG encoding failed; encoding in this thread', error)
    }
  }
  return img.toPNG()
}

/** Write a picture by temp file + rename: with the write no longer synchronous, nothing that reads
 *  the cache (the existence check above, the thumbnail protocol) can see a half-written PNG. */
async function writePicture(path: string, bytes: Buffer, beforeWrite?:()=>void): Promise<void> {
  if(beforeWrite){beforeWrite();writeFileSync(path,bytes,{flag:'wx'});return}
  const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(temp, bytes)
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

async function readRevealSteps(path: string): Promise<number | undefined> {
  // A count is small even if the generated metadata file has been replaced.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
  if (!file) return undefined
  try {
    const stats = await file.stat()
    if (!stats.isFile() || stats.size > 8) return undefined
    const buffer = Buffer.alloc(8)
    const { bytesRead } = await file.read(buffer)
    const value = buffer.toString('utf8', 0, bytesRead)
    return /^\d+$/.test(value) ? Number(value) : undefined
  } catch { return undefined }
  finally { await file.close().catch(() => {}) }
}

function illustrationIn(html: string): { head: string; slide: string } | null {
  const stage = '<div class="stage" id="stage">'
  const at = html.indexOf(stage, html.indexOf('</head>'))
  const end = html.lastIndexOf('</section></div></main>')
  if (at < 0 || end < at || !/<body\b[^>]*\bdata-tw-illustration\b/.test(html)) return null
  return { head: html.slice(0, at), slide: html.slice(at + stage.length, end + '</section>'.length) }
}

// Zoom keeps the stylesheet's CSS viewport at 1280×720 while the hidden window
// only paints the pixels needed for an example card.
function sizeIllustrationWindow(win: BrowserWindow, compact: boolean): void {
  if (illustrationPixels !== compact) {
    win.setContentSize(compact ? EXAMPLE_WIDTH : DECK_WIDTH, compact ? EXAMPLE_HEIGHT : DECK_HEIGHT)
  }
  win.webContents.setZoomFactor(compact ? EXAMPLE_WIDTH / DECK_WIDTH : 1)
  illustrationPixels = compact
}

async function ensureDeckLoaded(deck: string | PreviewVariant | EncodedEditorDeck, signal: AbortSignal, authoring: boolean,
  shouldYield?: () => boolean, illustration?: boolean, markedAuthoringKey?: string): Promise<BrowserWindow> {
  const checkCancelled = (): void => {
    if (signal.aborted || !helperWindowsAllowed() || shouldYield?.()) throw new Error('Thumbnail render cancelled')
  }
  checkCancelled()
  const example = illustration && typeof deck === 'string' ? illustrationIn(deck) : null
  if (example && loadedIllustrationHead === example.head && renderWin && !renderWin.isDestroyed()) {
    const win = renderWin
    const swapped = await rendererWork(win.webContents.executeJavaScript(`(() => {
      const stage = document.getElementById('stage');
      if (!stage || !document.body.hasAttribute('data-tw-illustration')) return false;
      stage.innerHTML = ${JSON.stringify(example.slide)};
      return true;
    })()`), signal)
    checkCancelled()
    if (swapped && illustrationPixels) {
      renderWinHtmlKey = null
      return win
    }
  }
  // A conservative deckKey alone says nothing about the local widget documents in this HTML.
  const html = typeof deck === 'string'
    ? markedAuthoringKey ? deck : markSlidePreviewHtml(deck, { localPages: true, authoring })
    : 'gzip' in deck ? deck : null
  const key = typeof deck === 'string' ? markedAuthoringKey ?? await deckKey(html as string) : deck.key
  checkCancelled() // hashing/marking above yielded: Quit may have started meanwhile
  if (renderWin && !renderWin.isDestroyed() && renderWinHtmlKey === key && illustrationPixels === !!example) return renderWin
  let win = renderWin
  if (!win || win.isDestroyed()) {
    if (!authoringRendererAllowed('thumbnail')) throw new Error('Thumbnail renderer is already in use')
    // A fresh memory-only session: embedded widgets share no cookies, permissions or app schemes.
    const isolated = session.fromPartition(`tw-thumbnail:${randomBytes(12).toString('hex')}`)
    const allowance = new Set<string>()
    hardenLivePageSession(isolated as unknown as LivePageSession, { allowance, userAgent: isolated.getUserAgent() })
    isolated.protocol.handle('twpresent', (request) => {
      const document = renderDocument
      if (request.method !== 'GET' || request.url !== document?.url) return new Response(null, { status: 404 })
      return htmlResponse(document.html)
    })
    isolated.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      if (details.resourceType === 'mainFrame' && details.url.startsWith('file:')) {
        callback({})
        return
      }
      if (details.resourceType === 'mainFrame' && details.url === renderDocument?.url) {
        callback({})
        return
      }
      // No DNS lookup or external request is needed by this self-contained local deck.
      callback({ cancel: !/^(data|blob):/.test(details.url) && details.url !== 'about:blank' && details.url !== 'about:srcdoc' })
    })
    // A real (not offscreen) hidden window — offscreen rendering is unreliable for capturePage.
    win = new BrowserWindow({
      show: false,
      width: DECK_WIDTH,
      height: DECK_HEIGHT,
      // Capture the full 16:9 content area, independent of the window frame.
      useContentSize: true,
      // disableDialogs: an alert / confirm / prompt from a page in a slide would otherwise put a
      // dialog on screen from a window nobody sees and hold the capture until it is dismissed.
      webPreferences: { ...livePageWebPreferences(isolated, false), offscreen: false, disableDialogs: true }
    })
    // The window hands nothing to the OS and downloads nothing.
    markHiddenRenderer(win, 'thumbnail')
    let releaseProxy = (): void => {}
    renderWin = win
    // Register cleanup before containment yields: shutdown can destroy this window during it.
    win.on('closed', () => {
      releaseProxy()
      if (renderWin === win) {
        renderWin = null
        renderWinHtmlKey = null
        loadedIllustrationHead = null
        illustrationPixels = false
      }
      isolated.protocol.unhandle('twpresent')
      void Promise.allSettled([isolated.clearStorageData(), isolated.clearCache()])
    })
    try {
      releaseProxy = await containCaptureSession(isolated, { denyAll: true })
      checkCancelled()
      await rendererWork(containCaptureContents(win.webContents), signal)
      checkCancelled()
    } catch (error) { releaseProxy(); if (!win.isDestroyed()) win.destroy(); throw error }
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })) // a hidden renderer opens nothing
    win.webContents.on('will-prevent-unload', (event) => event.preventDefault()) // a beforeunload handler never holds the next deck back
    win.webContents.setAudioMuted(true)
  }
  renderWinHtmlKey = null // not valid until the load below succeeds
  loadedIllustrationHead = null
  const url = `twpresent://thumbnail/${key}.html`
  try {
    checkCancelled()
    if (!example && illustrationPixels) sizeIllustrationWindow(win, false)
    if (html !== null) {
      renderDocument = { url, html }
      await rendererWork(win.loadURL(url), signal)
    } else {
      const variant = deck as PreviewVariant
      if (!regularVariantFile(variant)) throw new Error('The preview variant is gone or refused.')
      await rendererWork(win.loadFile(variant.path), signal)
    }
    if (example) sizeIllustrationWindow(win, true)
    checkCancelled()
    if (!await rendererWork(captureNetworkReady(win.webContents), signal)) throw Error('Thumbnail capture containment unavailable')
    // Online players cannot load in this network-isolated capture window. Keep their
    // slide recognisable in Grid and the design picker with a static label.
    await rendererWork(win.webContents.insertCSS(`
      figure.slide-embed-video::after {
        content: "Online video";
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        background: var(--paper, white);
        color: var(--ink, black);
        font: 600 clamp(16px, 3cqw, 44px)/1.2 var(--sans, sans-serif);
        border: 1px solid var(--line);
        border-radius: 8px;
      }
    `), signal)
    checkCancelled()
    renderWinHtmlKey = key
    loadedIllustrationHead = example?.head ?? null
    return win
  } catch (err) {
    // Routine pre-emption already waited for the load/renderer operation to
    // settle. Reload the next deck in this contained window. A broken renderer
    // still needs to be replaced.
    if (!signal.aborted && !shouldYield?.()) destroyRenderWin()
    throw err
  } finally {
    renderDocument = null
  }
}

/**
 * Render one PNG thumbnail per slide of a compiled presentation.
 *
 * Slides are addressed by index. The runtime renders exactly the slide carrying the
 * `.slide.active` class (`.slide.active { display: grid }`; all others `display:none`)
 * inside `#stage`, where `stage.querySelectorAll('.slide')` is the ordered slide list —
 * the same order as the projections array. We drive navigation by setting
 * `location.hash = '#' + slide.dataset.id` and dispatching a `hashchange` event, which the
 * runtime listens for and routes through its own `goTo()` → `renderAudience()` (applying
 * autofit, fragments, zoom). A direct `.active` toggle by index is used as a fallback when
 * hash routing is a no-op (e.g. the hash already matches the target slide).
 *
 * Returns a map of slide key → absolute PNG path. Cache-keyed by `key`: if the PNG already
 * exists it is reused and the slide is not re-rendered. On error, whatever was rendered so
 * far is returned (partial beats nothing).
 */
export async function renderThumbnails(
  opts: RenderThumbnailsOptions
): Promise<Record<string, string>> {
  if (!helperWindowsAllowed()) return {}
  return enqueueRender(opts, opts.requestKey, opts.background === true)
}

/**
 * The prewarm's render (thumbnail-prewarm.ts): the lowest priority there is. It starts only when no
 * other render is waiting, and any other request interrupts it between two slides (thumbnail-queue.ts);
 * `interrupted` then says so, and the slides it finished are on disk.
 */
export async function renderThumbnailsIdle(
  opts: RenderThumbnailsOptions & { requestKey: string }
): Promise<{ rendered: Record<string, string>; interrupted: boolean }> {
  if (!helperWindowsAllowed()) return { rendered: {}, interrupted: true }
  let interrupted = false
  let yielded = false
  const ask = opts.shouldYield
  const shouldYield = ask ? (): boolean => {
    if (yielded) return true
    try { yielded = ask() } catch { yielded = true }
    if (yielded) interrupted = true
    return yielded
  } : undefined
  const rendered = await enqueueRender({ ...opts, shouldYield, onInterrupted: () => { interrupted = true } }, opts.requestKey, 'idle')
  return { rendered, interrupted }
}

/** Stop the render (running or waiting) asked for under this request key; it settles with what it has. */
export function cancelThumbnailRender(requestKey: string): void {
  enqueueRender.cancel(requestKey)
}

/** cancelThumbnailRender for every request key starting with `prefix` (all of a window's talks). */
export function cancelThumbnailRenders(prefix: string): void {
  enqueueRender.cancelPrefix(prefix)
}

/** Shutdown cancels anonymous work too; a prefix only cancels named owners. */
export function cancelAllThumbnailRenders(): void { enqueueRender.cancelAll() }

/** A newer request is on its way under this key: a waiting render is dropped, and a running one
 *  finishes the slide it is capturing (written and cached as usual) and takes no further slide. */
export function supersedeThumbnailRender(requestKey: string): void {
  enqueueRender.supersede(requestKey)
}

// The slides the author is looking at, per request key (the active slide first, then the strip's
// visible range), as the renderer last reported them. A render under that key captures these first.
const thumbnailFocus = new Map<string, number[]>()

/** Record which slides (deck indices) are on screen for renders under this request key. */
export function setThumbnailFocus(requestKey: string, indices: unknown): void {
  const clean = cleanThumbnailFocus(indices)
  if (clean.length) thumbnailFocus.set(requestKey, clean)
  else thumbnailFocus.delete(requestKey)
}

/** Forget the focus of every request key starting with `prefix` (a closed window, a switched talk). */
export function clearThumbnailFocus(prefix: string): void {
  for (const key of [...thumbnailFocus.keys()]) if (key.startsWith(prefix)) thumbnailFocus.delete(key)
}

/** Whether a render somebody is waiting for (anything but the prewarm) is running or queued, and when
 *  one was last asked for (Date.now() clock, 0 if never). */
export function thumbnailForeground(): { busy: boolean; lastAt: number } {
  return { busy: enqueueRender.foregroundBusy(), lastAt: enqueueRender.lastForegroundAt() }
}

/** Close the hidden render window, and with it the renderer process and every deck it has held, when
 *  no render is using it. The next render opens a fresh one. True when it was closed (or none was open). */
export function recycleRenderWindow(): boolean {
  if (rendering) return false
  destroyRenderWin()
  return true
}

/** The OS process id of the hidden render window's renderer, or null when there is no window. */
export function renderWindowProcessId(): number | null {
  try {
    return renderWin && !renderWin.isDestroyed() ? renderWin.webContents.getOSProcessId() : null
  } catch {
    return null
  }
}

async function renderThumbnailsSerialized(
  opts: RenderThumbnailsOptions & { onInterrupted?: () => void },
  signal: AbortSignal,
  superseded: AbortSignal,
  yieldToVariant: () => boolean
): Promise<Record<string, string>> {
  if (signal.aborted || !helperWindowsAllowed()) return {}
  rendering = true
  try {
    return await renderThumbnailsInWindow(opts, signal, superseded, yieldToVariant)
  } finally {
    rendering = false
    if (signal.aborted || superseded.aborted) opts.onInterrupted?.()
  }
}

// A saved projection can name an unchanged picture differently. Remember the
// actual file for each exact artwork identity from the last complete Grid render.
const gridArtwork = new Map<string, { pictures: Map<string, string>; bytes: number }>()
const GRID_ARTWORK_BYTES = 512 * 1024
let gridArtworkBytes = 0

function rememberGridArtwork(cacheDir: string, slides: RenderThumbnailsOptions['slides'], result: Record<string, string>): void {
  gridArtworkBytes -= gridArtwork.get(cacheDir)?.bytes ?? 0
  gridArtwork.delete(cacheDir)
  const pictures = new Map<string, string>()
  let bytes = 0
  for (const slide of slides) {
    const png = result[slide.key]
    if (!slide.artworkHash || !png || pictures.has(slide.artworkHash)) continue
    if (!basename(png).startsWith(slide.artworkHash.slice(0, 16) + '-')) continue
    bytes += (slide.artworkHash.length + png.length) * 2
    if (bytes > GRID_ARTWORK_BYTES) return
    pictures.set(slide.artworkHash, png)
  }
  if (!pictures.size) return
  while (gridArtworkBytes + bytes > GRID_ARTWORK_BYTES) {
    const oldest = gridArtwork.keys().next().value!
    gridArtworkBytes -= gridArtwork.get(oldest)!.bytes
    gridArtwork.delete(oldest)
  }
  gridArtwork.set(cacheDir, { pictures, bytes })
  gridArtworkBytes += bytes
}

async function renderThumbnailsInWindow(
  opts: RenderThumbnailsOptions,
  signal: AbortSignal,
  superseded: AbortSignal,
  yieldToVariant: () => boolean
): Promise<Record<string, string>> {
  const { slides, cacheDir, authoring = true } = opts
  // A prepared variant exists only for a deck with no remote page: no artwork to fetch or name.
  // Its file may have been pruned since (preview-variant.ts): then mark fullHtml here, as before.
  const given = authoring ? usablePreviewVariant(opts.preview) : undefined
  const preview = given && regularVariantFile(given) ? given : undefined
  const markedAuthoringKey = authoring ? opts.markedAuthoringKey : undefined
  const fullHtml = preview || markedAuthoringKey || opts.editorDeck
    ? opts.fullHtml : await withRemoteEmbedArtwork(opts.fullHtml, signal, opts.shouldYield)
  const document = opts.editorDeck ?? fullHtml
  if (!document) return {}
  // Public-page pictures can refresh without a compiler model change. Preserve the model-key
  // suffix for thumbnail protocol lookups, but include actual remote artwork in persisted names.
  const artwork = preview || fullHtml === undefined ? '' : [...fullHtml.matchAll(/<img data-tw-embed-artwork[^>]*>/g)].map(match => match[0]).join('')
  const artworkKey = artwork ? (await deckKey(artwork)).slice(0, 16) + '-' : ''
  const pace = opts.paceMs && opts.paceMs > 0
    ? (): Promise<void> => new Promise((resolve) => setTimeout(resolve, opts.paceMs))
    : nextTurn
  const result: Record<string, string> = {}
  const canReuseArtwork = opts.reuseMatchingArtwork && opts.editorDeck
  const priorArtwork = canReuseArtwork ? gridArtwork.get(cacheDir)?.pictures : undefined

  opts.beforeWrite?.()
  if (!opts.memoryOnly && !existsSync(cacheDir)) mkdirSync(cacheDir, { recursive: true })

  // Decide up front which slides actually need rendering; if all are cached, skip the window.
  const pending: Array<{ index: number; key: string; cacheKey: string; layout?: string; pngPath: string }> = []
  const cachedFile = (file: string): Promise<boolean> => access(file).then(() => true, () => false)
  for (const [arrayIndex, slide] of slides.entries()) {
    if (signal.aborted || superseded.aborted) break
    const baseKey = slide.cacheKey ?? slide.key
    const pictureKey = artworkKey ? artworkKey + baseKey.replace(/^[0-9a-f]{16}-/, '') : baseKey
    const cacheKey = opts.prune === 'layout' ? 'layout-' + pictureKey : pictureKey
    const pngPath = join(cacheDir, `${cacheKey}.png`)
    const prior = slide.artworkHash && priorArtwork?.get(slide.artworkHash)
    const cached = opts.memoryOnly ? undefined
      : await cachedFile(pngPath) ? pngPath : prior && await cachedFile(prior) ? prior : undefined
    const steps = cached && opts.onRevealSteps ? await readRevealSteps(cached + '.reveal-steps') : undefined
    if (cached && !opts.inspect && (!opts.onRevealSteps || steps !== undefined)) {
      if (steps !== undefined) opts.onRevealSteps?.(steps)
      result[slide.key] = cached
      const prefix = cached.slice(0, -'.png'.length)
      // Re-attach any cached carousel parts under the same filename.
      for (let i = 0; await cachedFile(`${prefix}__${i}.png`); i++) result[`${slide.key}__${i}`] = `${prefix}__${i}.png`
    } else {
      pending.push({ index: slide.index ?? arrayIndex, key: slide.key, cacheKey, layout: slide.layout, pngPath })
    }
  }

  if (!signal.aborted && Object.keys(result).length) opts.onProgress?.({ ...result })
  const pruneOlderArtwork = async (): Promise<void> => {
    if (opts.memoryOnly || !artworkKey || signal.aborted || opts.prune === 'layout') return
    const verified = new Set(slides.filter(slide => result[slide.key]).map(slide => (slide.cacheKey ?? slide.key).replace(/^[0-9a-f]{16}-/, '')))
    await pruneThumbnailArtwork(cacheDir, thumbnailArtworkNamespace(cacheDir, app.getPath('userData')), artworkKey, verified, console.warn)
  }
  const pruneCompleted = async (): Promise<void> => {
    const cancelled = (): boolean => signal.aborted || superseded.aborted || opts.shouldYield?.() === true
    if (cancelled()) return
    await pruneOlderArtwork()
    if (!opts.memoryOnly && opts.prune && slides.every(slide => result[slide.key])) {
      if (canReuseArtwork) rememberGridArtwork(cacheDir, slides, result)
      await pruneThumbnailRevisions(cacheDir, thumbnailArtworkNamespace(cacheDir, app.getPath('userData')),
        Object.values(result), opts.prune, cancelled)
    }
  }
  if (signal.aborted || superseded.aborted || pending.length === 0) { await pruneCompleted(); return result }

  if (renderWinIdleTimer) { clearTimeout(renderWinIdleTimer); renderWinIdleTimer = null }

  try {
    let win: BrowserWindow
    try {
      win = await ensureDeckLoaded(preview ?? document, signal, authoring, opts.shouldYield, opts.illustration, markedAuthoringKey)
    } catch (error) {
      // The variant's file was pruned or refused between the check above and the load: load the deck
      // from fullHtml instead, as without a variant (no remote page on it, so it is the same document).
      if (!preview || signal.aborted || !helperWindowsAllowed() || opts.shouldYield?.()) throw error
      console.warn('[thumbnails] the preview variant could not be loaded; loading the deck itself', error)
      win = await ensureDeckLoaded(document, signal, authoring, opts.shouldYield, opts.illustration, markedAuthoringKey)
    }

    // Still one slide at a time in this one window; only the choice of the next slide changes: the
    // slides on screen first (re-read before every pick), then the rest in deck order.
    const requestKey = opts.requestKey
    const plan = createCapturePlan(pending, requestKey ? () => thumbnailFocus.get(requestKey) : undefined)
    let capturedThisTurn = false
    for (let item = plan.next(); item; item = plan.next()) {
      // One slide at a time, with a turn of the event loop between them: the queue never holds the
      // main process for more than one short step (or the caller's pace, a longer pause).
      await pace()
      // Superseded: the newer request takes over from here. Checked only BETWEEN slides, so the
      // capture under way below always completes and is cached (cancellation still stops at once).
      if (signal.aborted || superseded.aborted || opts.shouldYield?.()) break
      // Keep the first needed capture responsive. On resumption the same plan will pick from the
      // slides still missing, with the latest viewport focus.
      if (capturedThisTurn && opts.yieldToVariants && yieldToVariant()) break
      try {
        if (opts.illustration) {
          const example = await rendererWork(captureCompactExample(win, item.index), signal).catch(() => null)
          if (signal.aborted || opts.shouldYield?.()) break
          if (example) {
            result[item.key] = example
            capturedThisTurn = true
            continue
          }
          if (illustrationPixels) {
            sizeIllustrationWindow(win, false)
            loadedIllustrationHead = null
          }
        }
        await rendererWork(navigateToSlide(win, item.index), signal)
        const { pending: stillPending } = await rendererWork(settle(win), signal)
        if (signal.aborted || opts.shouldYield?.()) break
        // DETERMINISM: never persist an INCOMPLETE render. A large image (e.g. an 8MP paste) can
        // miss settle's decode window under load — capturing a blank. Caching that blank made it
        // STICK (the cache key is the slide model, stable until the slide changes), so the preview
        // stayed blank while Present/handout — fresh, uncached — were fine. If any image is still
        // unloaded, skip the cache write: the slide stays uncached and the next compile re-renders
        // it (and succeeds once the machine is idle). A transient blank can no longer become permanent.
        if (stillPending > 0) {
          console.warn(`[thumbnails] slide ${item.index} (${item.key}): ${stillPending} item(s) not painted in time — NOT caching (will retry next compile)`)
          continue
        }
        // RIGHT-SLIDE GUARANTEE: re-assert the target as the SOLE active slide immediately before
        // capture. The image-settle wait above can be long, and the runtime can async re-navigate
        // (autofit / a pending hashchange rAF) during it — leaving a DIFFERENT slide showing, so the
        // screenshot captured the wrong slide (e.g. slide 44's thumbnail showed slide 1). That wrong
        // capture has loaded images, so the "don't cache blank" guard above does NOT catch it, and it
        // got cached → the scrambled strip with no recovery. We re-toggle + verify; if the target is
        // not the sole active slide we DON'T cache (skip), so a wrong capture can never persist.
        const target = await rendererWork(forceActiveSlide(win, item.index), signal)
        if (!target?.ok) {
          console.warn(`[thumbnails] slide ${item.index} (${item.key}): could not isolate it as the active slide — NOT caching (will retry)`)
          continue
        }
        if (opts.inspect) {
          const { layout, selector, title } = opts.inspect.check
          const input = JSON.stringify({ layout, selector, title })
          const evidence: LayoutPreviewEvidence = await rendererWork(win.webContents.executeJavaScript(
            `(async () => { await document.fonts.ready; return (${measureLayoutPreview.toString()})(${input}); })()`
          ), signal)
          if (!opts.inspect.accepts(evidence)) continue
        }
        const img: NativeImage = await rendererWork(win.webContents.capturePage(), signal)
        if (signal.aborted || opts.shouldYield?.()) break
        const png = await encodePng(opts.memoryOnly ? img.resize({ width: opts.illustration ? EXAMPLE_WIDTH : 960 }) : img)
        if (opts.onRevealSteps && typeof target.revealSteps === 'string' && /^\d{1,8}$/.test(target.revealSteps)) {
          opts.onRevealSteps(Number(target.revealSteps))
        }
        if (opts.memoryOnly) {
          result[item.key] = 'data:image/png;base64,' + png.toString('base64')
          capturedThisTurn = true
          continue
        }
        await writePicture(item.pngPath, png, opts.beforeWrite)
        result[item.key] = item.pngPath
        if (opts.onRevealSteps && typeof target.revealSteps === 'string' && /^\d{1,8}$/.test(target.revealSteps)) {
          await writePicture(item.pngPath + '.reveal-steps', Buffer.from(target.revealSteps), opts.beforeWrite).catch(() => {})
        }
        capturedThisTurn = true

        // ADR-0022: ONLY a carousel (the active slide carries .card-gallery[data-exclusive]) gets
        // per-sub-slide thumbnails — one full-frame capture per stepped full-bleed sub-slide.
        if (await rendererWork(activeSlideHasCarousel(win), signal)) {
          const parts = await rendererWork(captureCarouselSubSlides(win), signal)
          for (let i = 0; i < parts.length; i += 1) {
            const p = join(cacheDir, `${item.cacheKey}__${i}.png`)
            await writePicture(p, await encodePng(parts[i]),opts.beforeWrite)
            result[`${item.key}__${i}`] = p
          }
        }
        if (!signal.aborted && !opts.shouldYield?.()) {
          const pictures: Record<string, string> = { [item.key]: item.pngPath }
          for (let i = 0; result[`${item.key}__${i}`]; i++) pictures[`${item.key}__${i}`] = result[`${item.key}__${i}`]
          opts.onProgress?.(pictures)
        }
      } catch (err) {
        // Partial is better than none — log and keep going.
        console.error(`[thumbnails] failed to render slide ${item.index} (${item.key}):`, err)
      }
    }
  } catch (err) {
    console.error('[thumbnails] render aborted:', err)
  } finally {
    // Keep the window for the next pause; drop it (and the deck it pins in memory) when idle.
    if (renderWinIdleTimer) clearTimeout(renderWinIdleTimer)
    if (helperWindowsAllowed() && renderWin && !renderWin.isDestroyed()) renderWinIdleTimer = setTimeout(destroyRenderWin, RENDER_WIN_IDLE_MS)
    else destroyRenderWin()
  }

  await pruneCompleted()
  return result
}

/**
 * Drive the deck to slide `index` using its own hash-based navigation, falling back to a
 * direct `.active` toggle if the hash route does not move the deck.
 */
async function navigateToSlide(win: BrowserWindow, index: number): Promise<void> {
  await win.webContents.executeJavaScript(
    `(() => {
      const stage = document.getElementById('stage');
      const slides = stage ? Array.from(stage.querySelectorAll('.slide')) : [];
      const target = slides[${index}];
      if (!target) return false;
      const id = target.dataset.id || '';
      if (id && location.hash !== '#' + id) {
        location.hash = '#' + id;
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      }
      // Fallback / guarantee: ensure the target is the one visible slide.
      slides.forEach((s, i) => s.classList.toggle('active', i === ${index}));
      return true;
    })()`,
    true
  )
}

/** A text-only, one-slide example has no navigation or media to settle. */
async function captureCompactExample(win: BrowserWindow, index: number): Promise<string | null> {
  if (index !== 0 || !illustrationPixels) return null
  const painted = await win.webContents.executeJavaScript(`(async () => {
    const slides = document.querySelectorAll('#stage .slide');
    const slide = slides[0];
    if (slides.length !== 1 || !slide?.classList.contains('active') ||
        slide.querySelector('img, video, canvas, iframe, .mindmap-mm, .mermaid-mm')) return false;
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    return Math.abs(innerWidth - ${DECK_WIDTH}) <= 2 && Math.abs(innerHeight - ${DECK_HEIGHT}) <= 2 &&
      slide.getBoundingClientRect().width > 0;
  })()`) as boolean
  if (!painted) return null
  const shot = await win.webContents.capturePage(undefined, { stayHidden: true })
  if (shot.isEmpty()) return null
  const png = await encodePng(shot.resize({ width: EXAMPLE_WIDTH }))
  return 'data:image/png;base64,' + png.toString('base64')
}

/**
 * Re-assert that ONLY slide `index` is active, immediately before capture, and verify it. The
 * image-settle wait can be long enough for the runtime to async re-navigate (autofit / a pending
 * hashchange rAF), leaving a different slide showing — so the screenshot would capture the wrong
 * slide (the "scrambled strip" bug). This forces the target active again WITHOUT re-dispatching a
 * hashchange (so the runtime isn't re-triggered), waits a frame, and returns true only when the
 * target is the single active slide. A false result tells the caller to skip caching.
 */
async function forceActiveSlide(win: BrowserWindow, index: number): Promise<{ ok: boolean; revealSteps?: string }> {
  return win.webContents.executeJavaScript(
    `new Promise((resolve) => {
      const stage = document.getElementById('stage');
      const slides = stage ? Array.from(stage.querySelectorAll('.slide')) : [];
      const target = slides[${index}];
      if (!target) { resolve({ ok: false }); return; }
      slides.forEach((s, i) => s.classList.toggle('active', i === ${index}));
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const active = stage.querySelectorAll('.slide.active');
        resolve({ ok: active.length === 1 && active[0] === target, revealSteps: target.dataset.twRevealSteps });
      }));
    })`,
    true
  )
}

/**
 * Wait for the active slide to be paintable: wait for every <img> on it to finish decoding
 * (base64-embedded images are NOT painted on the first frame, so a bare double-rAF captured blank
 * thumbnails), then a double requestAnimationFrame for layout. Returns the number of images STILL
 * not loaded when the cap fires (0 = fully painted) so the caller can refuse to cache an incomplete
 * render. The cap is generous (10s) because a large paste (e.g. 8MP) decodes slowly under load; the
 * "don't cache incomplete" guard means an over-cap slide simply retries rather than caching blank.
 */
async function settle(win: BrowserWindow): Promise<{ pending: number }> {
  return win.webContents.executeJavaScript(
    `new Promise((resolve) => {
      // ONLY the VISIBLE images on the slide being captured. The old selector was
      // '.slide.active img, #stage img' — the '#stage img' part grabbed images from EVERY slide
      // (hundreds of hidden, inlined base64 images on inactive slides) that never decode while
      // display:none, so the "don't cache incomplete" guard skipped every slide → blank strip.
      // Scope to '.slide.active img' and drop hidden ones (e.g. inactive carousel sub-cards).
      const isVisible = (i) => { try { return i.checkVisibility ? i.checkVisibility() : (i.offsetParent !== null || i.offsetWidth > 0 || i.offsetHeight > 0); } catch { return true; } };
      const collect = () => Array.from(document.querySelectorAll('.slide.active img')).filter(isVisible);
      const pendingDiagrams = () => Array.from(document.querySelectorAll('.slide.active .mindmap-mm:not([data-mm-painted]), .slide.active .mermaid-mm:not(:has(svg, .mmd-error))')).filter(isVisible).length;
      const stillPending = () => collect().filter((i) => !(i.complete && i.naturalWidth > 0)).length + pendingDiagrams();
      // A clip paints its POSTER (a data: jpeg) until played; it's a <video poster> attribute, not an
      // <img>, so decode it explicitly before capture or the strip thumbnail is a blank frame (ADR-0028).
      const posterDecodes = Array.from(document.querySelectorAll('.slide.active video')).filter(isVisible).map((v) => {
        const src = v.getAttribute('poster'); if (!src) return Promise.resolve();
        const im = new Image(); im.src = src; return im.decode ? im.decode().catch(() => {}) : Promise.resolve();
      });
      const pagePaint = document.querySelector('.slide.active figure[data-embed="local"] iframe[srcdoc]') ? new Promise(r => setTimeout(r, 700)) : Promise.resolve();
      const diagramPaint = pendingDiagrams() ? new Promise((resolveDiagram) => {
        const limit = performance.now() + 3000;
        const check = () => pendingDiagrams() && performance.now() < limit ? requestAnimationFrame(check) : resolveDiagram();
        check();
      }) : Promise.resolve();
      const done = () => Promise.all([...posterDecodes, pagePaint, diagramPaint]).then(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve({ pending: stillPending() }))));
      const imgs = collect();
      const pending = imgs.filter((i) => !(i.complete && i.naturalWidth > 0));
      if (pending.length === 0) { done(); return; }
      let left = pending.length;
      let finished = false;
      const tick = () => { if (finished) return; left -= 1; if (left <= 0) { finished = true; done(); } };
      pending.forEach((i) => {
        // Count each image AT MOST ONCE — load/error/decode can all fire for the same image, and
        // double-counting drops the counter to 0 before later images load → a blank/partial capture.
        let counted = false;
        const one = () => { if (counted) return; counted = true; tick(); };
        i.addEventListener('load', one, { once: true });
        i.addEventListener('error', one, { once: true });
        if (typeof i.decode === 'function') { i.decode().then(one).catch(one); }
      });
      setTimeout(() => { if (!finished) { finished = true; done(); } }, 10000);
    })`,
    true
  )
}

/** True when the active slide's rendered content is a CAROUSEL (ADR-0022) — i.e. it carries a
 *  `.card-gallery[data-exclusive]` stepping container of full-bleed sub-slides. */
async function activeSlideHasCarousel(win: BrowserWindow): Promise<boolean> {
  return win.webContents.executeJavaScript(
    `(() => {
      const stage = document.getElementById('stage');
      const active = (stage && stage.querySelector('.slide.active')) || document.querySelector('.slide.active');
      return Boolean(active && active.querySelector(${JSON.stringify(CAROUSEL_SELECTOR)}));
    })()`,
    true
  )
}

/**
 * ADR-0022: capture each full-bleed CAROUSEL sub-slide as its own full-frame thumbnail. A sub-slide
 * (`.card-gallery[data-exclusive] > .card.carousel-subslide`) is a real slide — only the one
 * carrying `.active-card` is painted (the rest are display:none). So we step the `active-card` class
 * across the sub-slides one at a time, let each settle (images decode + layout), and capturePage the
 * whole frame — exactly how each sub-slide looks when stepped to in Present. Restores the original
 * active sub-slide afterwards so the slide's own thumbnail/state is unchanged.
 */
async function captureCarouselSubSlides(win: BrowserWindow): Promise<NativeImage[]> {
  const count: number = await win.webContents.executeJavaScript(
    `(() => {
      const stage = document.getElementById('stage');
      const active = (stage && stage.querySelector('.slide.active')) || document.querySelector('.slide.active');
      const gallery = active && active.querySelector(${JSON.stringify(CAROUSEL_SELECTOR)});
      if (!gallery) return 0;
      return gallery.querySelectorAll(':scope > .card.carousel-subslide').length;
    })()`,
    true
  )
  const imgs: NativeImage[] = []
  for (let i = 0; i < count; i += 1) {
    await win.webContents.executeJavaScript(
      `(() => {
        const stage = document.getElementById('stage');
        const active = (stage && stage.querySelector('.slide.active')) || document.querySelector('.slide.active');
        const gallery = active && active.querySelector(${JSON.stringify(CAROUSEL_SELECTOR)});
        if (!gallery) return false;
        const subs = Array.from(gallery.querySelectorAll(':scope > .card.carousel-subslide'));
        subs.forEach((s, idx) => s.classList.toggle('active-card', idx === ${i}));
        return true;
      })()`,
      true
    )
    await settle(win)
    try {
      imgs.push(await win.webContents.capturePage())
    } catch {
      /* skip a sub-slide that fails to capture */
    }
  }
  // Restore the first sub-slide as the shown one (the runtime's arrival default).
  await win.webContents.executeJavaScript(
    `(() => {
      const stage = document.getElementById('stage');
      const active = (stage && stage.querySelector('.slide.active')) || document.querySelector('.slide.active');
      const gallery = active && active.querySelector(${JSON.stringify(CAROUSEL_SELECTOR)});
      if (!gallery) return false;
      const subs = Array.from(gallery.querySelectorAll(':scope > .card.carousel-subslide'));
      subs.forEach((s, idx) => s.classList.toggle('active-card', idx === 0));
      return true;
    })()`,
    true
  )
  return imgs
}
