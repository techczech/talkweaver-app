import { AUTHORING_MARKER_BRIDGE } from './authoring-video-markers-runtime.ts'
import { installAuthoringRevealRuntime } from './authoring-reveal-runtime.ts'
import { AUTHORING_SEARCH_BRIDGE } from './authoring-search-runtime.ts'

const PREVIEW_STYLE = `<style data-tw-preview-style>
body[data-tw-preview] .share-footer,
body[data-tw-preview] footer.footer,
body[data-tw-preview] .progress,
body[data-tw-preview] .drawer,
body[data-tw-preview] .notes-drawer,
body[data-tw-preview] .nav-panel,
body[data-tw-preview] .notes-panel,
body[data-tw-preview] .mynotes-panel,
body[data-tw-preview] .help-fab,
body[data-tw-preview] .help-overlay,
body[data-tw-preview] .note-pop,
body[data-tw-preview] .focus-banner,
body[data-tw-preview] .license-modal,
body[data-tw-preview] .lightbox,
body[data-tw-preview] .embed-return-btn,
body[data-tw-preview] .presenter-reminder,
body[data-tw-preview] .section-timer-float,
body[data-tw-preview] .presenter-root,
body[data-tw-preview] #presenterBtn { display: none !important; }
body[data-tw-preview] .share-shell { min-height: 100vh; grid-template-rows: 1fr; }
</style>`

// The scheme-hosted preview has its own origin, so the parent cannot synthesise arrow keys
// inside it. postMessage crosses that boundary and this bridge replays the deck step locally.
const STEP_BRIDGE = `<script data-tw-step-bridge>window.addEventListener('message',function(e){var d=e&&e.data;if(e&&e.source!==window.parent)return;if(d&&d.type==='tw-step'&&(d.key==='ArrowRight'||d.key==='ArrowLeft')){window.dispatchEvent(new KeyboardEvent('keydown',{key:d.key,code:d.key,bubbles:true}))}})</script>`
const AUTHORING_STEP_BRIDGE = STEP_BRIDGE.replace(
  'window.dispatchEvent(new KeyboardEvent',
  'if(!document.dispatchEvent(new CustomEvent("tw-preview-step",{cancelable:true,detail:d.key==="ArrowRight"?1:-1})))return;window.dispatchEvent(new KeyboardEvent'
)
const PREVIEW_COMMIT_BRIDGE = `<script data-tw-preview-commit>
if (window.parent !== window) window.parent.postMessage({ type: 'tw-preview-committed', url: location.href }, '*');
</script>`
const PAINT_READY_BRIDGE = `<script data-tw-paint-ready>
async function reportPreviewReady() {
  if (window.parent === window) return;
  const url = location.href;
  const active = () => {
    const slide = document.querySelector('.slide.active');
    return slide && (!location.hash || location.hash === '#' + encodeURIComponent(slide.dataset.id)) ? slide : null;
  };
  const slide = active() || await new Promise(resolve => {
    const inspect = () => { if (active()) done(active()); };
    const watch = new MutationObserver(inspect);
    const done = element => { clearTimeout(timeout); watch.disconnect(); resolve(element); };
    const timeout = setTimeout(() => done(active()), 1000);
    watch.observe(document.getElementById('stage') || document.body, { subtree: true, attributes: true, attributeFilter: ['class'] });
  });
  if (!slide) return;
  await Promise.allSettled([document.fonts.ready, ...Array.from(slide.querySelectorAll('img'), image => {
    if (image.loading === 'lazy') image.loading = 'eager';
    return image.decode();
  })]);
  if (location.href !== url || active() !== slide) return;
  // The staging iframe is hidden and Chromium can pause its animation callbacks.
  // Flush layout here so it can report that its fonts, images and slide are ready.
  if (slide.getBoundingClientRect().width) {
    document.dispatchEvent(new Event('tw-preview-painted'));
    window.parent.postMessage({ type: 'tw-preview-ready', url, slideId: slide.dataset.id }, '*');
  }
}
window.addEventListener('DOMContentLoaded', reportPreviewReady, { once: true });
window.addEventListener('hashchange', reportPreviewReady);
</script>`


/** A preview document: the HTML text, or the file the compile's process wrote it to (preview-variant.ts),
 *  served from disk so the main process holds no copy of it. */
export type EncodedEditorDeck = { gzip: Uint8Array; key: string }
export type SlidePreviewDocument = string | EncodedEditorDeck | { file: string; variant?: unknown }

export type SlidePreviewStore = {
  get: (id: string) => SlidePreviewDocument | undefined
  set: (id: string, html: SlidePreviewDocument) => void
}

const documentBytes = (html: SlidePreviewDocument | undefined): number =>
  typeof html === 'string' ? html.length * 2 : html && 'gzip' in html ? html.gzip.byteLength : 0

/** Create the small FIFO store used by the main process for scheme-hosted preview documents. */
export function createSlidePreviewStore(maxEntries = 8, maxBytes = 128 * 1024 * 1024): SlidePreviewStore {
  const previews = new Map<string, SlidePreviewDocument>()
  let bytes = 0
  return {
    get: (id) => previews.get(id),
    set: (id, html) => {
      bytes -= documentBytes(previews.get(id))
      previews.delete(id)
      previews.set(id, html)
      bytes += documentBytes(html)
      // The latest URL must remain loadable even if its document alone exceeds the budget.
      while (previews.size > 1 && (previews.size > maxEntries || bytes > maxBytes)) {
        const oldest = previews.keys().next().value
        if (oldest === undefined) break
        bytes -= documentBytes(previews.get(oldest))
        previews.delete(oldest)
      }
    }
  }
}

export function slidePreviewUrl(id: string, slideId = ''): string {
  const base = `twpresent://preview/${encodeURIComponent(id)}.html`
  return slideId ? `${base}#${encodeURIComponent(slideId)}` : base
}

export function slidePreviewIdFromUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'twpresent:' || url.hostname !== 'preview') return null
    const match = url.pathname.match(/^\/([^/]+)\.html$/)
    return match ? decodeURIComponent(match[1]) : null
  } catch {
    return null
  }
}

/** Low-level filename encoding; whole-document identity is the legacy/raw-HTML fallback only. */
export function thumbnailDocumentCacheKey(documentId: string, slideKey: string): string {
  return `${documentId}-${slideKey}`
}

export interface ThumbnailProjectionRow {
  slide_id?: string
  reveal_enabled?: true
  source_line?: number | null
  render_hash?: string
  thumbnail_hash?: string
  content_hash?: string
  layout?: string
  triggers?: Record<string, string>
}

export interface IndexedThumbnailSlide {
  key: string
  cacheKey: string
  artworkHash?: string
  layout?: string
  index: number
}

/** One picture identity policy for editor, background and selected-slide thumbnails. */
function thumbnailSlideAt(row: ThumbnailProjectionRow, index: number, documentId: string): IndexedThumbnailSlide | null {
  const key = row.render_hash || row.content_hash || row.slide_id || ''
  if (!key) return null
  return {
    key,
    cacheKey: thumbnailDocumentCacheKey(row.thumbnail_hash?.slice(0, 16) || documentId, key),
    artworkHash: row.thumbnail_hash,
    layout: row.triggers?.layout ?? row.layout,
    index
  }
}

export function thumbnailSlides(rows: ThumbnailProjectionRow[], documentId: string): IndexedThumbnailSlide[] {
  return rows.map((row, index) => thumbnailSlideAt(row, index, documentId))
    .filter((slide): slide is IndexedThumbnailSlide => slide !== null)
}

/** Keep displayed pictures across a compile only when their EXACT artwork identity still matches.
 * Model keys alone miss fonts/section colours/media; legacy rows deliberately retain nothing. */
export function retainMatchingThumbnails(
  pictures: Record<string, string> | null,
  before: readonly ThumbnailProjectionRow[] | null,
  after: readonly ThumbnailProjectionRow[] | null
): Record<string, string> {
  if (!pictures || !before || !after) return {}
  const byArtwork = new Map<string, string>()
  for (const row of before) {
    const key = row.render_hash || row.content_hash || row.slide_id
    if (key && row.thumbnail_hash && pictures[key]) byArtwork.set(row.thumbnail_hash, key)
  }
  const kept: Record<string, string> = {}
  for (const row of after) {
    const key = row.render_hash || row.content_hash || row.slide_id
    const prior = row.thumbnail_hash && byArtwork.get(row.thumbnail_hash)
    if (!key || !prior) continue
    kept[key] = pictures[prior]
    for (let i = 0; pictures[`${prior}__${i}`]; i++) kept[`${key}__${i}`] = pictures[`${prior}__${i}`]
  }
  return kept
}

/** Build one thumbnail request while retaining its position in the full compiled deck. */
export function selectedThumbnailSlide(
  rows: ThumbnailProjectionRow[],
  slideId: string,
  documentId: string
): IndexedThumbnailSlide | null {
  const index = rows.findIndex((row) => row.slide_id === slideId)
  return index < 0 ? null : thumbnailSlideAt(rows[index], index, documentId)
}

/** The same, for a slide named by its 1-based heading line (one with no `{id=…}` yet). */
export function selectedThumbnailSlideAtLine(
  rows: ThumbnailProjectionRow[],
  headingLine: number,
  documentId: string
): IndexedThumbnailSlide | null {
  const index = rows.findIndex((row) => row.source_line === headingLine)
  return index < 0 ? null : thumbnailSlideAt(rows[index], index, documentId)
}

/** Mark shared preview HTML so Slide Focus and Inspector use the same chrome-free stage. */
export function markSlidePreviewHtml(rawHtml: string, options: { localPages?: boolean; authoring?: boolean } = {}): string {
  // A preview never plays or loads an audio chip's file: drop the <audio> elements (and any inlined
  // data URI) before the preview document exists. The chip itself stays as a static label.
  // Conservative consumers keep the poster. The authoring opt-in preserves the compiled document;
  // the runtime activates it only on the current slide, inside its original opaque sandbox.
  const silent = rawHtml.replace(/<audio\b[^>]*>\s*<\/audio>/gi, '')
  const html = options.localPages ? silent : silent.replace(/\sdata-embed-doc="[^"]*"/g, '')
  const withHook = /<body\b[^>]*data-tw-preview/i.test(html)
    ? html
    : /<body\b[^>]*>/i.test(html)
    ? html.replace(/<body\b([^>]*)>/i, '<body$1 data-tw-preview>')
    : html
  const withPages = options.localPages
    ? withHook.replace(/<body\b([^>]*)>/i, (tag, attrs) => /data-tw-preview-pages/.test(tag) ? tag : `<body${attrs} data-tw-preview-pages>`)
    : withHook
  const withStyle = withPages.includes('data-tw-preview-style')
    ? withPages
    : withPages.includes('</head>')
    ? withPages.replace('</head>', `${PREVIEW_STYLE}\n</head>`)
    : PREVIEW_STYLE + withPages
  // The compiled deck EMBEDS the presenter template as a string, so '</body>' occurs inside
  // script literals long before the document's real closing tag. A first-occurrence replace
  // split a script mid-string ("Unexpected end of input", dead runtime, blank stage) — anchor
  // the bridge at the LAST '</body>', which is the document's own.
  if (withStyle.includes('data-tw-step-bridge')) return withStyle
  const authoring = options.authoring !== false
  const marked = authoring ? installAuthoringRevealRuntime(withStyle) : withStyle
  // The first script can acknowledge a committed navigation while the deck is still streaming.
  const head = authoring ? /<head\b[^>]*>/i.exec(marked) : null
  const document = head ? marked.replace(head[0], head[0] + PREVIEW_COMMIT_BRIDGE) : marked
  const bridge = authoring ? (head ? '' : PREVIEW_COMMIT_BRIDGE) + AUTHORING_STEP_BRIDGE + AUTHORING_MARKER_BRIDGE + PAINT_READY_BRIDGE + AUTHORING_SEARCH_BRIDGE : STEP_BRIDGE
  const at = document.lastIndexOf('</body>')
  return at < 0
    ? document + bridge
    : document.slice(0, at) + bridge + document.slice(at)
}
export const SLIDE_PREVIEW_SURFACES = ['workspace', 'detail', 'intro-example', 'review-before', 'review-after'] as const
export type SlidePreviewSurface = typeof SLIDE_PREVIEW_SURFACES[number]

/** The editor's selected slide, with a current heading for a derived id that changed on edit. */
export type AuthoringSlideTarget = { slideId: string; headingLine?: number; fallbackToDeck?: boolean }
export type SingleSlideCompileTarget = Omit<AuthoringSlideTarget, 'fallbackToDeck'> & { thumbnail?: boolean; contextual?: boolean; illustration?: boolean }
