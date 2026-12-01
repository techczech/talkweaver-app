// Building and writing a published handout's pages, OFF the main process's thread (Dominik,
// 0.38.2-preview.1: "publishing handout ties up TalkWeaver with a beachball but works").
//
// A heavy handout is tens of megabytes of text: the compile inlines every picture, the pages are
// built and searched as whole strings, every picture is re-encoded to fit Cloudflare Pages' 25 MiB
// file limit when needed, and the files are hashed and written. Done on the main process's thread, each of
// those steps held it for up to a second at a time, and macOS showed the beachball. So this work
// runs in a worker thread (handout-pages-worker.ts, started by the main process for one publish and
// ended with it). The main process keeps everything that reads its own state or decides what may be
// published: the flush of the open talk, ENTRY FIRST (every link and the redirect file checked
// before anything is written), the short-id registry, the redirect file, the check after the build
// and the upload (handout-publishing.ts). What it hands over here is plain data, already checked.
//
// Two kinds of job:
//   talk   Publish handout: compile the talk (as talk:export-handout does), build the Download page,
//          the lazy page and the home page, then write them (below).
//   run    Publish handout for this Run: compile the talk as the live deck is compiled (the same
//          defaults and media folders), apply the Run's pathway and cover (runHandoutSourceFrom, which
//          Build Run handout also uses), then build the Run's handout, its copy in the talk's dist/
//          folder, the lazy page and the home page (buildRunHandoutHtml, also shared).
//   pages  Pages the caller has built already: only the writing happens here.
// All public views share slide assets. The builder writes assets first and then renames page
// files into place. The download embeds media within the inline budget and links to overflow pictures.
//
// No Electron import and erasable TypeScript only: scripts/test-handout-from-buffer.mjs and
// test-prework-publish.mjs run `buildHandoutPages` in their own process, as the worker does.
import { pageTitleOf } from '../shared/page-title.ts'
import type { PublicationFileCheck } from '../shared/publication-files.ts'
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { withoutPreworkSlides, type CompiledPrework } from '../shared/run-prework.ts'
import type { HandoutHomeDetails } from '../shared/handout-home.ts'
import { stampHandoutUrl } from '../shared/handout-stamp.ts'
import { injectPathwayRuntime, resolvePathways, type Pathway, type PathwaySlideRow } from './pathways.ts'
import { injectRunCoverMetadata } from './runs.ts'
import { requireAllowedAssetRoots } from './compile-roots.ts'
import { compressImages, IMAGE_STEPS, SLIM_TARGET_BYTES } from './handout-slimming.ts'
import { createHandoutMediaStager } from './handout-media-assets.ts'
import { appWrittenLoopback } from './handout-publishing.ts'
import { withRunExtraIds, type PlacedRunExtra, type RunExtrasModel } from '../../compiler/scripts/lib/run-extras.mjs'
import type { RunExtraSlide } from '../shared/run-extras.ts'

export { withRunExtraIds, type PlacedRunExtra, type RunExtrasModel }

/**
 * A compile for a Run (work-files ticket 25, compiler run-extras.mjs): its id, its pathway's slides (null: the
 * full talk) and its extra slides from the Run record, which the compiler makes into slides of their own.
 */
export type RunCompileOption = { id: string; slideIds: string[] | null; extraSlides: RunExtraSlide[] }

/**
 * The Run's extra slides as its compile placed them, with the deck's final slide order (model.runExtras), which
 * withRunExtraIds takes their places from; none for a talk's own compile.
 */
export function placedRunExtras(model: Record<string, unknown>): RunExtrasModel {
  const runExtras = model.runExtras as { slides?: unknown; order?: unknown } | undefined
  const slides = Array.isArray(runExtras?.slides) ? runExtras.slides.filter((slide): slide is PlacedRunExtra => Boolean(slide) && typeof (slide as PlacedRunExtra).id === 'string') : []
  const order = Array.isArray(runExtras?.order) ? runExtras.order.filter((id): id is string => typeof id === 'string') : undefined
  return { slides, ...(order ? { order } : {}) }
}

/**
 * What of a Run its handout's deck depends on: its cover, its id and extra slides (ticket 25) and, for a
 * pathway Run, its pathway with the talk's pathways (`pathways`, as the talk's manifest holds them).
 */
export function runForHandoutOf(
  run: { id: string; eventTitle?: string; talkTitle: string; plannedDate?: string; startedAt: string; slideSet: { kind: 'full' } | { kind: 'pathway'; pathwayId: string }; extraSlides?: RunExtraSlide[] },
  pathways: () => Pathway[],
): RunForHandout {
  const base = {
    eventTitle: run.eventTitle, talkTitle: run.talkTitle, plannedDate: run.plannedDate, startedAt: run.startedAt, runId: run.id,
    ...(run.extraSlides?.length ? { extraSlides: run.extraSlides } : {}),
  }
  return run.slideSet.kind === 'pathway' ? { ...base, pathway: { id: run.slideSet.pathwayId, pathways: pathways() } } : base
}

/**
 * The compile option for a Run's handout: the Run's extra slides, placed against its pathway's slides. None for
 * a Run without extra slides, whose handout deck is then the talk's own compile (the same cache entry).
 */
export function runCompileOption(run: RunForHandout): RunCompileOption | undefined {
  if (!run.runId || !run.extraSlides?.length) return undefined
  const pathway = run.pathway ? run.pathway.pathways.find((item) => item.id === run.pathway?.id) : undefined
  return { id: run.runId, slideIds: pathway ? [...pathway.slideIds] : null, extraSlides: run.extraSlides }
}

export type HandoutPage = { fileName: string; html: string; lazy?: boolean }

/** What buildVenuePageHtml takes, beyond the slides: the job's own fields fill the rest. */
export type VenueSource = { title: string; slides: unknown[]; styles: unknown; license?: unknown; liveTalkSlug?: string }

export type HandoutPreflightJob = { kind: 'preflight'; compilerDir: string; outlinePath: string; text: string; assetRoots: string[]; run?: RunCompileOption }

export type HandoutPagesJob = HandoutPreflightJob | ({
  compilerDir: string
  /** The handout's folder in the site (already checked by writableSiteFolder). */
  talkOutDir: string
  siteDir: string
  slug: string
  /** The live address the pages may carry, or ''. */
  live: string
  /** The handout's own link (checked): the QR code and the venue screen's join link. */
  url: string
  qr: string
  downloadFile: string
  handoutFile: string
} & (
  | {
      kind: 'talk'
      outlinePath: string
      /** The flushed outline, with pooled references resolved. */
      text: string
      /** The outline as flushed, for the frontmatter title. */
      outline: string
      assetRoots: string[]
      /** handoutHomeDetails({ outline }), made by the main process. */
      homeDetails: HandoutHomeDetails
    }
  | {
      kind: 'run'
      outlinePath: string
      /** The flushed outline, with pooled references resolved. */
      text: string
      /** The compile's defaults and media folders: the live deck's (prepareTalk with timerSettings()). */
      defaults: Record<string, unknown>
      assetRoots: string[]
      /** The talk's slug: the live room the handout follows. */
      talkSlug: string
      run: RunForHandout
      /**
       * handoutHomeDetails({ outline, run }), handoutHomePrework(form, 'pre-work/') and
       * handoutHomePostwork(form, 'post-work/'), made by the main process: the home page links to the
       * Run's work pages (work-files ticket 16); the handout itself carries no form.
       */
      homeDetails: HandoutHomeDetails
      homePrework: unknown
      homePostwork?: unknown
      /** The Run's extras (ticket 24: intro note and links), as the Run record holds them; only a Run's home page shows them. */
      homeExtras?: unknown
      /** The Run's handout as a file on this computer (talk folder/dist/<slug>-handout.html), written as Build Run handout writes it. */
      distPath: string
    }
  | {
      kind: 'pages'
      /** The Download page, the lazy page and the home page, built. */
      pages: HandoutPage[]
      venue: VenueSource
    }
))

/** A Run's compiled deck, as the main process makes it (index.ts runHandoutSource). */
export type RunHandoutSource = {
  /** The compiled deck with the Run's pathway and cover applied. */
  html: string
  title: string
  /** The talk's pre-work steps: never ordinary slides of a Run's handout. */
  preworkSlideIds: string[]
  /** The talk's slug: the live room the handout follows. */
  liveTalkSlug: string
}

/** What of a Run its handout's deck depends on. */
export type RunForHandout = {
  eventTitle?: string
  talkTitle: string
  plannedDate?: string
  startedAt: string
  /** The Run's pathway, with the talk's pathways as the manifest holds them; absent for the full talk. */
  pathway?: { id: string; pathways: Pathway[] }
  /** The Run's id and its extra slides (ticket 25, from the Run record), compiled in. Absent: the talk's slides only. */
  runId?: string
  extraSlides?: RunExtraSlide[]
}

/**
 * A Run's deck from the talk's compiled model and its per-slide rows: the Run's pathway (its slides
 * only) and its cover (event and date) applied, and which slides it shows. A pathway that is no longer
 * in the manifest is refused. A model compiled for the Run (runCompileOption) has the Run's extra slides
 * in place; with a pathway they join its slides, each after its chosen slide or at the end (ticket 25).
 */
export function runHandoutSourceFrom(
  model: Record<string, unknown>, rows: PathwaySlideRow[] | null, run: RunForHandout, slug: string, liveTalkSlug: string,
): { source: RunHandoutSource; slideIds: string[]; missing: string[] } {
  let html = String(model.fullHtml ?? '')
  let slideIds: string[]
  let missing: string[] = []
  if (run.pathway) {
    const resolved = resolvePathways(run.pathway.pathways, rows ?? []).find((pathway) => pathway.id === run.pathway?.id)
    if (!resolved) throw new Error('The Run pathway no longer exists.')
    slideIds = withRunExtraIds(resolved.present.map((row) => row.slide_id), placedRunExtras(model))
    missing = resolved.missing
    html = injectPathwayRuntime(html, slideIds, run.pathway.id)
  } else {
    slideIds = (rows ?? []).map((row) => row.slide_id)
  }
  const prework = model.prework as { slideIds?: unknown } | undefined
  const preworkSlideIds = Array.isArray(prework?.slideIds) ? prework.slideIds.filter((id): id is string => typeof id === 'string') : []
  return {
    source: {
      html: injectRunCoverMetadata(html, run.eventTitle ?? run.talkTitle, run.plannedDate ?? run.startedAt.slice(0, 10)),
      title: pageTitleOf(model, slug), preworkSlideIds, liveTalkSlug,
    },
    slideIds, missing,
  }
}

export type HandoutSlideImages = { total: number; included: number; placeholders: number }

export type HandoutPagesResult = {
  publicationFiles?: PublicationFileCheck
  warnings: string[]
  slideImages?: HandoutSlideImages
  /** A Run's job: the slides its handout shows, and the pathway's slides that are no longer in the talk. */
  slideIds?: string[]
  missing?: string[]
}


const load = async <T>(compilerDir: string, file: string): Promise<T> => (await import(pathToFileURL(join(compilerDir, file)).href)) as T

/**
 * A Run's handout from its compiled deck: the self-contained page, and (`lazyAssets`) the page that
 * loads its slide media lazily. A Run handout never lists a talk's `{prework}` steps as slides, and
 * carries no pre-work form (work-files ticket 16: pre-work and post-work have pages of their own).
 */
export async function buildRunHandoutHtml(
  compilerDir: string, source: RunHandoutSource,
  options: { slug: string; workerBaseUrl: string; lazyAssets?: boolean; onlineVideoUrl?: string },
): Promise<{ html: string; lazyHtml?: string; slides: Array<{ id: string; html: string; notes: string }>; styles: string }> {
  const { extractStyles, extractSlides } = await load<{ extractStyles: (html: string) => string; extractSlides: (html: string) => Array<{ id: string; html: string; notes: string }> }>(compilerDir, 'lib/04-html-extraction.mjs')
  const { buildShareHtml } = await load<{ buildShareHtml: (args: Record<string, unknown>) => string }>(compilerDir, 'lib/09-output-builders.mjs')
  const styles = extractStyles(source.html)
  const preworkIds = new Set(source.preworkSlideIds)
  const allSlides = extractSlides(source.html)
  const slides = allSlides.filter((slide) => !preworkIds.has(slide.id))
  const shareArgs = {
    title: source.title, slides, styles, includeNotes: false, slug: options.slug,
    workerBaseUrl: options.workerBaseUrl, liveTalkSlug: source.liveTalkSlug, onlineVideoUrl: options.onlineVideoUrl,
  }
  const html = buildShareHtml(shareArgs)
  // The published <slug>.html sits beside the home page (index.html): it links back to it.
  const lazyHtml = options.lazyAssets ? buildShareHtml({ ...shareArgs, lazyAssets: true, homeHref: './' }) : undefined
  return { html, lazyHtml, slides, styles }
}

/** Build (for a talk or a Run) and write a handout's pages. Runs in the worker; tests run it in their own process. */
export async function buildHandoutPages(job: HandoutPagesJob): Promise<HandoutPagesResult> {
  if (job.kind === 'preflight') {
    const { prepareSource } = await load<{ prepareSource: (...args: unknown[]) => Promise<{ publicationFiles: PublicationFileCheck }> }>(job.compilerDir, 'lib/08-source-adapters.mjs')
    const model = await prepareSource(job.outlinePath, job.text, basename(job.outlinePath), statSync(job.outlinePath), undefined,
      { allowedAssetRoots: requireAllowedAssetRoots(job.assetRoots, 'Publication file check'), publicationPreflight: true, ...(job.run ? { run: job.run } : {}) })
    if (!model.publicationFiles) throw new Error('This compiler cannot check publication files before building.')
    return { warnings: [], publicationFiles: model.publicationFiles }
  }
  const { compilerDir, talkOutDir, siteDir, slug, live, url, qr, downloadFile, handoutFile } = job
  const stageMedia = createHandoutMediaStager(talkOutDir)
  const publishMedia = {
    publishVideo: async (...args: Parameters<typeof stageMedia>) => (await stageMedia(...args)).src,
    publishImage: stageMedia,
    imageInlineLimitBytes: SLIM_TARGET_BYTES,
    mediaInlineBudgetBytes: 96 * 1024 * 1024,
    limitPublishedWidgets: true,
  }
  let pages: HandoutPage[]
  let venue: VenueSource
  let slideIds: string[] | undefined
  let missing: string[] | undefined
  let slideImages: HandoutSlideImages | undefined
  // Keep publication dependency failures; editorial hints are not publish/phase warnings.
  let sourceWarnings: string[] = []
  if (job.kind === 'talk') {
    // Build the handout HTML exactly like talk:export-handout (share-no-notes).
    const { prepareSource } = await load<{ prepareSource: (...args: unknown[]) => Promise<Record<string, unknown>> }>(compilerDir, 'lib/08-source-adapters.mjs')
    // The worker applies the published QR address to its render copy of the flushed outline.
    const text = stampHandoutUrl(job.text, url)
    const model = await prepareSource(job.outlinePath, text, slug, statSync(job.outlinePath), undefined, {
      allowedAssetRoots: requireAllowedAssetRoots(job.assetRoots, 'The handout build'),
      ...publishMedia,
    })
    sourceWarnings = publicationSourceWarnings(model.warnings)
    const title = pageTitleOf(model, slug)
    const fullHtml = model.fullHtml as string
    const { extractStyles, extractSlides } = await load<{ extractStyles: (html: string) => unknown; extractSlides: (html: string) => Array<{ id: string; html: string; notes: string }> }>(compilerDir, 'lib/04-html-extraction.mjs')
    const { buildShareHtml } = await load<{ buildShareHtml: (args: Record<string, unknown>) => string }>(compilerDir, 'lib/09-output-builders.mjs')
    const styles = extractStyles(fullHtml)
    // Ticket 09: pre-work steps are never slides of a handout (the evergreen one included).
    const slides = withoutPreworkSlides(extractSlides(fullHtml), model.prework as CompiledPrework | undefined)
    const counts = model.imageCounts as Record<string, { total: number; included: number }> | undefined
    if (counts) {
      slideImages = { total: 0, included: 0, placeholders: 0 }
      for (const { id } of slides) {
        const count = counts[id]
        if (!count) continue
        slideImages.total += count.total
        slideImages.included += count.included
      }
      slideImages.placeholders = slideImages.total - slideImages.included
    }
    const license = model.license
    const shareArgs = { title, slides, styles, includeNotes: false, slug, license, workerBaseUrl: live, liveTalkSlug: slug, onlineVideoUrl: url }
    const handoutHtml = buildShareHtml(shareArgs)
    // <slug>.html links back to the home page beside it (index.html).
    const lazyHandoutHtml = buildShareHtml({ ...shareArgs, lazyAssets: true, homeHref: './' })
    // The home page the QR code and short link open: the handout bundle in home mode (locked design
    // 2026-10-07 "Handout 4b"), so its live layout is the handout's own live client.
    const { buildHandoutHomePageHtml } = await load<{ buildHandoutHomePageHtml: (args: Record<string, unknown>) => string }>(compilerDir, 'lib/handout-home-page.mjs')
    const homeHtml = buildHandoutHomePageHtml({
      title, slides, styles, slug, license, workerBaseUrl: live, liveTalkSlug: slug, lazyAssets: true,
      // The Download target is handed over as a file NAME; the compiler makes the relative, encoded link.
      home: { url, qr, downloadFile, ...job.homeDetails },
    })
    pages = [
      { fileName: downloadFile, html: handoutHtml, lazy: false },
      { fileName: handoutFile, html: lazyHandoutHtml },
      { fileName: 'index.html', html: homeHtml },
    ]
    venue = { title, slides, styles, license, liveTalkSlug: slug }
  } else if (job.kind === 'run') {
    // The talk compiled as the live deck is (prepareTalk: the outline's own file name for its slug).
    const talkFileSlug = basename(job.outlinePath).replace('-outline.md', '')
    const { prepareSource } = await load<{ prepareSource: (...args: unknown[]) => Promise<Record<string, unknown>> }>(compilerDir, 'lib/08-source-adapters.mjs')
    const { buildPerSlideProjections } = await load<{ buildPerSlideProjections: (model: unknown, slug: string) => PathwaySlideRow[] | null }>(compilerDir, 'lib/10-projections.mjs')
    const run = runCompileOption(job.run)
    const text = stampHandoutUrl(job.text, url)
    const model = await prepareSource(job.outlinePath, text, talkFileSlug, statSync(job.outlinePath), job.defaults, {
      allowedAssetRoots: requireAllowedAssetRoots(job.assetRoots, 'The handout build'),
      ...publishMedia,
      ...(run ? { run } : {}),
    })
    sourceWarnings = publicationSourceWarnings(model.warnings)
    const from = runHandoutSourceFrom(model, buildPerSlideProjections(model, talkFileSlug) ?? null, job.run, talkFileSlug, job.talkSlug)
    slideIds = from.slideIds
    missing = from.missing
    const built = await buildRunHandoutHtml(compilerDir, from.source, { slug, workerBaseUrl: live, lazyAssets: true, onlineVideoUrl: url })
    // The Run's handout as a file on this computer too, as Build Run handout writes it: only inside a
    // talk folder that is there (a vanished vault is never re-created).
    const distDir = dirname(job.distPath)
    if (!existsSync(distDir)) mkdirSync(distDir)
    writeFileSync(job.distPath, built.html, 'utf8')
    venue = { title: from.source.title, slides: built.slides, styles: built.styles, license: null, liveTalkSlug: job.talkSlug }
    // The home page (locked design 2026-10-07 "Handout 4b"): the Run's handout bundle in home mode. The day,
    // start time and event go in its navy band; a planned start ahead gives the "before the talk" layout.
    const { buildHandoutHomePageHtml } = await load<{ buildHandoutHomePageHtml: (args: Record<string, unknown>) => string }>(compilerDir, 'lib/handout-home-page.mjs')
    const homeHtml = buildHandoutHomePageHtml({
      ...venue, slug, workerBaseUrl: live, lazyAssets: true,
      home: { url, qr, downloadFile, ...job.homeDetails, prework: job.homePrework, postwork: job.homePostwork ?? null, extras: job.homeExtras ?? null },
    })
    pages = [
      { fileName: downloadFile, html: built.html, lazy: false },
      { fileName: handoutFile, html: built.lazyHtml ?? built.html },
      { fileName: 'index.html', html: homeHtml },
    ]
  } else {
    pages = job.pages
    venue = job.venue
  }

  // All online views share one set of slide assets, including the venue screen. Very large
  // HTML is shipped in section-sized parts on static Pages.
  mkdirSync(talkOutDir, { recursive: true })
  const { publishLazyHandoutPagesAsync } = await load<{
    publishLazyHandoutPagesAsync: (
      dir: string, pages: HandoutPage[], options: {
        bounded: true
        compress: (html: string, minBytes?: number) => Promise<string>
        validateChunkedPage: (fileName: string, html: string) => void
      }
    ) => Promise<{ warnings: string[] }>
  }>(compilerDir, 'lib/handout-lazy-assets.mjs')
  const { buildVenuePageHtml, buildUnavailableVenuePageHtml } = await load<{ buildVenuePageHtml: (args: Record<string, unknown>) => string; buildUnavailableVenuePageHtml: () => string }>(compilerDir, 'lib/venue-page.mjs')
  const venueHtml = buildVenuePageHtml({ ...venue, slug, workerBaseUrl: live, qr, handoutUrl: url, lazyAssets: true })
  const compressed = new Map<string, string>()
  const written = await publishLazyHandoutPagesAsync(talkOutDir, [...pages, { fileName: 'p/index.html', html: venueHtml }], {
    bounded: true,
    validateChunkedPage: (fileName, html) => {
      // The site's final pass checks the .html entry point. Check the full original before it
      // becomes binary parts, where that pass cannot see the app's live and join links.
      const localAddress = appWrittenLoopback(fileName, html)
      if (localAddress) throw new Error(`${fileName}: ${localAddress}. Upload stopped before splitting the page.`)
    },
    compress: (html, minBytes) => Buffer.byteLength(html) > SLIM_TARGET_BYTES
      ? compressImages(html, { ...IMAGE_STEPS[1], effort: 1 }, minBytes, compressed)
      : Promise.resolve(html),
  })
  writeFileSync(join(siteDir, '404.html'), buildUnavailableVenuePageHtml(), 'utf8')
  return { warnings: [...sourceWarnings, ...written.warnings], ...(slideImages ? { slideImages } : {}), ...(slideIds ? { slideIds, missing: missing ?? [] } : {}) }
}

function publicationSourceWarnings(warnings: unknown): string[] {
  return Array.isArray(warnings) ? warnings.filter((warning): warning is string => typeof warning === 'string' &&
    /^(?:missing-asset|missing-image|asset-outside-vault|widget-media-omitted|publish-media-poster|publish-image-unavailable):/.test(warning)) : []
}
