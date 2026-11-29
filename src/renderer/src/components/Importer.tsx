import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronLeft,
  Clipboard,
  FileInput,
  FilePlus2,
  FolderOpen,
  Image as ImageIcon,
  LoaderCircle,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  X
} from 'lucide-react'
import type {
  ImportCleanupPass,
  ImportLayout,
  ImportProgress,
  ImportRepresentation,
  ImportRunDetail,
  ImportRunManifest,
  ImportRendererRecord,
  ImportSlideFilter,
  ImportSlideRecord,
  ImportSourceInfo,
  ImportSuggestion,
  ImporterSettings
} from '../../../shared/importer'
import { DEFAULT_IMPORTER_SETTINGS, isFlaggedImportStatus } from '../../../shared/importer'
import KeyboardHelp from './KeyboardHelp'
import { openSettingsAt } from '../lib/open-settings'
import { PPT_EXTRACTOR_BUTTON, PPT_EXTRACTOR_POINTER, PPT_EXTRACTOR_URL, SLIDE_PICTURES_LABEL, rendererNotice } from '../../../shared/importer-renderer-notice'
import {
  appendImportSources,
  effectiveImportDestination,
  importRequestsForBatch,
  resetImportDestination,
  setImportDestination,
  sourceTitle,
  type ImportDestinationOverrides
} from '../../../shared/importer-batch'
import {
  IMPORT_LAYOUT_CATEGORIES,
  IMPORT_LAYOUT_CATEGORY_LABELS,
  IMPORT_LAYOUT_CHOICES,
  isImportLayout
} from '../../../shared/importer-layouts'
import { SplitTalkTitleButton } from './SplitTalkTitleButton'
import { moveSelection, visibleSlides } from './importerModel'
import '../ui-kit.css'
import '../importer.css'
import '../importer-batch.css'
import { commandRan } from '../commands/command-ran'

type Draft = { title: string; layout: ImportLayout; representation: ImportRepresentation; markdown: string }

const PASSES: Array<{ id: ImportCleanupPass; label: string }> = [
  { id: 'structural-parity', label: 'Structural parity' },
  { id: 'layout-repair', label: 'Layout repair' },
  { id: 'accessibility', label: 'Accessibility' },
  { id: 'editorial', label: 'Editorial' }
]

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'imported-talk'
}

function currentMarkdown(slide: ImportSlideRecord): string {
  return slide.decision.manualOverride?.markdown
    ?? (slide.decision.representation === 'fallback' ? slide.decision.fallbackMarkdown : slide.decision.candidateMarkdown)
}

function draftOf(slide: ImportSlideRecord): Draft {
  return {
    title: slide.decision.manualOverride?.title ?? slide.decision.title,
    layout: slide.decision.manualOverride?.layout ?? 'auto',
    representation: slide.decision.manualOverride?.representation ?? slide.decision.representation,
    markdown: currentMarkdown(slide)
  }
}

function statusLabel(run: ImportRunManifest): string {
  if (run.status === 'failed') return 'Needs attention'
  if (run.status === 'review') return 'Ready to review'
  if (run.status === 'reviewed') return 'Reviewed'
  return run.status.replace('-', ' ')
}

export default function Importer({
  isOpen,
  onClose,
}: {
  isOpen: boolean
  onClose: () => void
}): JSX.Element | null {
  const [runs, setRuns] = useState<ImportRunManifest[]>([])
  const [detail, setDetail] = useState<ImportRunDetail | null>(null)
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null)
  const [sources, setSources] = useState<ImportSourceInfo[]>([])
  const [destinationOverrides, setDestinationOverrides] = useState<ImportDestinationOverrides>({})
  const [title, setTitle] = useState('')
  const [subtitle, setSubtitle] = useState('')
  const [splitTitles, setSplitTitles] = useState<Record<string, { title: string; subtitle: string }>>({})
  const [slug, setSlug] = useState('')
  const [topicFolder, setTopicFolder] = useState('')
  const [slideRange, setSlideRange] = useState('')
  // Saved defaults (Settings → Importing) plus this import's own switches. Coming back from Settings
  // refreshes the defaults without undoing a switch flipped here for this import.
  const [savedSettings, setSavedSettings] = useState<ImporterSettings>(DEFAULT_IMPORTER_SETTINGS)
  const [overrides, setOverrides] = useState<Partial<ImporterSettings>>({})
  const settings = useMemo<ImporterSettings>(() => ({ ...savedSettings, ...overrides }), [savedSettings, overrides])
  const setSettings = useCallback((update: (current: ImporterSettings) => ImporterSettings) => {
    setOverrides((current) => {
      const next = update({ ...savedSettings, ...current })
      const changed: Partial<ImporterSettings> = {}
      for (const key of Object.keys(next) as Array<keyof ImporterSettings>) if (next[key] !== savedSettings[key]) (changed as Record<string, unknown>)[key] = next[key]
      return changed
    })
  }, [savedSettings])
  const [capabilities, setCapabilities] = useState<{ available: boolean; platform: string; renderer: ImportRendererRecord } | null>(null)
  const rendererInfo = rendererNotice(capabilities?.renderer)
  const [helpOpen, setHelpOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<ImportProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ImportSlideFilter>('all')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [originalUrl, setOriginalUrl] = useState<string | null>(null)
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({})
  const [previewLoading, setPreviewLoading] = useState(false)
  const [cleanupSlides, setCleanupSlides] = useState<Set<number>>(() => new Set())
  const [cleanupPasses, setCleanupPasses] = useState<Set<ImportCleanupPass>>(() => new Set(PASSES.map((pass) => pass.id)))
  const [pack, setPack] = useState<{ packId: string; packDir: string } | null>(null)
  const [suggestions, setSuggestions] = useState<ImportSuggestion[]>([])
  const [suggestionErrors, setSuggestionErrors] = useState<string[]>([])
  const searchRef = useRef<HTMLInputElement>(null)

  const reloadRuns = useCallback(async (): Promise<void> => {
    const next = await window.tw.importer.listRuns()
    setRuns(next)
  }, [])

  const loadRun = useCallback(async (runId: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const next = await window.tw.importer.getRun(runId)
      setDetail(next)
      setSelectedNumber((current) => next.slides.some((slide) => slide.slideNumber === current) ? current : (next.slides[0]?.slideNumber ?? null))
      setCleanupSlides(new Set(next.slides.filter((slide) => isFlaggedImportStatus(slide.status)).map((slide) => slide.slideNumber)))
      setPack(null)
      setSuggestions([])
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    if (!isOpen) return
    void Promise.all([reloadRuns(), window.tw.importer.getSettings(), window.tw.importer.capabilities()])
      .then(([, loadedSettings, loadedCapabilities]) => { setSavedSettings(loadedSettings); setCapabilities(loadedCapabilities) })
    // Returning from the Settings window: pick up any changed defaults.
    const refresh = (): void => { void window.tw.importer.getSettings().then(setSavedSettings).catch(() => undefined) }
    window.addEventListener('focus', refresh)
    const stopProgress = window.tw.importer.onProgress(setProgress)
    return () => { window.removeEventListener('focus', refresh); stopProgress?.() }
  }, [isOpen, reloadRuns])

  const selectedSlide = useMemo(
    () => detail?.slides.find((slide) => slide.slideNumber === selectedNumber) ?? null,
    [detail, selectedNumber]
  )

  useEffect(() => {
    if (!detail || !selectedSlide) { setPreviewLoading(false); return }
    let current = true
    setPreviewLoading(true)
    void window.tw.talk.selectedThumbnail(
      detail.manifest.talk.outlinePath,
      detail.outlineContent,
      selectedSlide.decision.sourceId
    ).then((rendered) => {
      if (!current) return
      if (rendered) {
        setThumbnails((existing) => ({ ...existing, [rendered.slideId]: rendered.url }))
      } else {
        setThumbnails((existing) => {
          const next = { ...existing }
          delete next[selectedSlide.decision.sourceId]
          return next
        })
      }
    }).catch(() => {
      if (!current) return
      setThumbnails((existing) => {
        const next = { ...existing }
        delete next[selectedSlide.decision.sourceId]
        return next
      })
    })
      .finally(() => { if (current) setPreviewLoading(false) })
    return () => { current = false }
  }, [detail?.manifest.talk.outlinePath, detail?.outlineContent, selectedSlide?.decision.sourceId])

  useEffect(() => { setThumbnails({}) }, [detail?.manifest.id])

  useEffect(() => {
    setDraft(selectedSlide ? draftOf(selectedSlide) : null)
    setOriginalUrl(null)
    if (detail && selectedSlide?.originalPath) {
      void window.tw.importer.originalDataUrl(detail.manifest.id, selectedSlide.slideNumber)
        .then(setOriginalUrl)
        .catch(() => setOriginalUrl(null))
    }
  }, [detail?.manifest.id, selectedSlide?.slideNumber])

  const visible = useMemo(
    () => detail ? visibleSlides(detail.slides, query, filter) : [],
    [detail, query, filter]
  )

  const chooseSources = useCallback(async (
    mode: 'files' | 'folder',
    behaviour: 'append' | 'replace' = 'replace'
  ): Promise<void> => {
    setError(null)
    try {
      const chosen = await window.tw.importer.chooseSources(mode)
      if (chosen.errors.length) setError(`${chosen.errors.length} PowerPoint file${chosen.errors.length === 1 ? '' : 's'} could not be read: ${chosen.errors.map((item) => item.path.split('/').at(-1)).join(', ')}`)
      if (!chosen.sources.length) {
        if (mode === 'folder' && !chosen.errors.length) setError('No PowerPoint files were found in that folder.')
        return
      }
      if (behaviour === 'append') {
        if (sources.length === 1 && subtitle.trim()) {
          setSplitTitles(current => ({ ...current, [sources[0].path]: { title: title.trim(), subtitle: subtitle.trim() } }))
        }
        setSources((current) => appendImportSources(current, chosen.sources))
        return
      }
      const nextTitle = sourceTitle(chosen.sources[0])
      setSources(chosen.sources)
      setDestinationOverrides({})
      setTitle(nextTitle)
      setSubtitle('')
      setSplitTitles({})
      setSlug(slugify(nextTitle))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [sources, subtitle, title])

  const chooseDestination = useCallback(async (sourcePath?: string): Promise<void> => {
    setError(null)
    try {
      const chosen = await window.tw.importer.chooseDestination()
      if (chosen == null) return
      if (sourcePath) {
        setDestinationOverrides((current) => setImportDestination(current, sourcePath, chosen))
      } else {
        setTopicFolder(chosen)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [])

  const beginImport = useCallback(async (): Promise<void> => {
    if (!sources.length || !title.trim() || !slug.trim()) return
    setBusy(true)
    setError(null)
    setProgress(null)
    try {
      const completed: ImportRunDetail[] = []
      const failures: string[] = []
      const requests = importRequestsForBatch({
        sources,
        singleTitle: title,
        singleSubtitle: subtitle,
        splitTitles,
        singleSlug: slug,
        defaultDestination: topicFolder,
        destinationOverrides,
        slideRange,
        settings
      })
      for (const [index, request] of requests.entries()) {
        const source = sources[index]
        try {
          const next = await window.tw.importer.start(request)
          completed.push(next)
        } catch {
          failures.push(source.fileName)
        }
        setProgress((current) => current ? { ...current, note: `${index + 1} of ${sources.length}: ${current.note}` } : null)
      }
      const last = completed.at(-1)
      if (last) {
        setDetail(last)
        setSelectedNumber(last.slides[0]?.slideNumber ?? null)
      }
      setSources([])
      setDestinationOverrides({})
      if (failures.length) setError(`Imported ${completed.length} of ${sources.length}. Failed: ${failures.join(', ')}. Failed runs remain available under Recent imports.`)
      await reloadRuns()
    } finally {
      setBusy(false)
    }
  }, [destinationOverrides, reloadRuns, settings, slideRange, slug, sources, splitTitles, subtitle, title, topicFolder])

  const resume = useCallback(async (runId: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const next = await window.tw.importer.resume(runId)
      setDetail(next)
      setSelectedNumber(next.slides[0]?.slideNumber ?? null)
      await reloadRuns()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      await reloadRuns()
    } finally {
      setBusy(false)
    }
  }, [reloadRuns])

  const applyDraft = useCallback(async (): Promise<void> => {
    if (!detail || !selectedSlide || !draft) return
    setBusy(true)
    try {
      const { layout, ...fields } = draft
      const patch = layout === 'auto' && !selectedSlide.decision.manualOverride?.layout ? fields : draft
      const next = await window.tw.importer.updateSlide(detail.manifest.id, selectedSlide.slideNumber, patch)
      setDetail(next)
      commandRan('importer.apply')
      await reloadRuns()
    } finally {
      setBusy(false)
    }
  }, [detail, draft, reloadRuns, selectedSlide])

  const resetDraft = useCallback(async (): Promise<void> => {
    if (!detail || !selectedSlide) return
    const next = await window.tw.importer.resetSlide(detail.manifest.id, selectedSlide.slideNumber)
    setDetail(next)
    setDraft(draftOf(next.slides.find((slide) => slide.slideNumber === selectedSlide.slideNumber)!))
    commandRan('importer.reset')
  }, [detail, selectedSlide])

  const preparePack = useCallback(async (): Promise<void> => {
    if (!detail) return
    const slideNumbers = cleanupSlides.size ? [...cleanupSlides] : detail.slides.map((slide) => slide.slideNumber)
    const passes = cleanupPasses.size ? [...cleanupPasses] : ['structural-parity' as const]
    setBusy(true)
    try {
      const created = await window.tw.importer.preparePack({ runId: detail.manifest.id, slideNumbers, passes })
      setPack(created)
      setSuggestions([])
      setSuggestionErrors([])
    } finally {
      setBusy(false)
    }
  }, [cleanupPasses, cleanupSlides, detail])

  const refreshSuggestions = useCallback(async (): Promise<void> => {
    if (!detail || !pack) return
    const result = await window.tw.importer.listSuggestions(detail.manifest.id, pack.packId)
    setSuggestions(result.suggestions)
    setSuggestionErrors(result.errors)
  }, [detail, pack])

  const applySuggestion = useCallback(async (suggestion: ImportSuggestion): Promise<void> => {
    if (!detail || !pack) return
    const next = await window.tw.importer.applySuggestion(detail.manifest.id, pack.packId, suggestion.slideNumber)
    setDetail(next)
    setSelectedNumber(suggestion.slideNumber)
  }, [detail, pack])

  useEffect(() => {
    if (!isOpen) return
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const editing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT'
      const key = event.key.toLowerCase()
      if (event.metaKey && key === 'enter') { event.preventDefault(); void applyDraft(); return }
      if (editing) return
      if (event.key === 'Escape') { event.preventDefault(); helpOpen ? setHelpOpen(false) : onClose(); return }
      if (event.metaKey && key === 'f') { event.preventDefault(); searchRef.current?.focus(); commandRan('importer.search'); return }
      if (event.metaKey && ['1', '2', '3'].includes(event.key)) {
        event.preventDefault()
        // The Tools views, in rail order: Studio, Runs (the old History key), the Importer (here already).
        if (event.key === '1') void window.tw.tools.open('studio')
        else if (event.key === '2') void window.tw.tools.open('runs')
        commandRan('importer.views')
        return
      }
      if (event.altKey && key === 'r') { event.preventDefault(); void resetDraft(); return }
      if (key === '?') { event.preventDefault(); setHelpOpen(true); commandRan('importer.help'); return }
      if (key === 'f') { event.preventDefault(); setFilter((value) => value === 'flagged' ? 'all' : 'flagged'); commandRan('importer.flagged'); return }
      if ((key === 'j' || key === 'k') && visible.length) {
        event.preventDefault()
        setSelectedNumber(moveSelection(visible, selectedNumber, key === 'j' ? 1 : -1))
      }
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [applyDraft, helpOpen, isOpen, onClose, resetDraft, selectedNumber, visible])

  if (!isOpen) return null
  const compiledUrl = selectedSlide ? thumbnails[selectedSlide.decision.sourceId] ?? null : null

  return (
    <div className="twi" role="dialog" aria-label="TalkWeaver Importer">
      <header className="tw-tools-bar twi-bar">
        <h2>Importer</h2>
        <span className="tw-sess-sp" />
        <button className="tw-btn tw-btn--quiet tw-btn--icon" aria-label="Open settings for Importer" title="Open settings for Importer" onClick={() => openSettingsAt('importing')}><Settings /></button>
        <button className="tw-btn tw-btn--quiet tw-btn--icon" aria-label="Keyboard cheat-sheet" title="Keyboard cheat-sheet (?)" onClick={() => setHelpOpen(true)}>?</button>
      </header>

      {error ? <div className="twi-error"><AlertTriangle /> {error}<button className="tw-btn tw-btn--quiet tw-btn--icon tw-btn--sm" aria-label="Dismiss" onClick={() => setError(null)}><X /></button></div> : null}
      {busy && progress ? <div className="twi-progress"><LoaderCircle className="spin" /><div><b>{progress.note}</b><span>{progress.completed} of {progress.total || '—'} · {progress.status}</span></div><progress max={Math.max(1, progress.total)} value={progress.completed} /></div> : null}

      {!detail ? (
        <main className="twi-start">
          <section className="twi-source-card twi-panel">
            <header className="twi-panel-head"><FileInput aria-hidden /><h2>Import PowerPoint slides</h2></header>
            <p className="twi-panel-note">Each slide keeps its text, notes and media, plus a picture of the slide as it looked. You decide which slides become editable TalkWeaver slides.</p>
            <div className="twi-status" aria-label="Status">
            <div className="twi-health"><b>{SLIDE_PICTURES_LABEL}:</b><span className={rendererInfo.ready ? 'ready' : 'blocked'}>{rendererInfo.statusLabel}</span>{rendererInfo.paths.length > 0 && <details className="twi-health-details"><summary>Details</summary>{rendererInfo.paths.map((path) => <small key={path}>{path}</small>)}</details>}</div>
            {rendererInfo.showPointer ? (
              <div className="twi-extractor" data-testid="importer-extractor-pointer">
                <small>{PPT_EXTRACTOR_POINTER}</small>
                <button className="tw-btn tw-btn--text" onClick={() => void window.tw.shell.openExternal(PPT_EXTRACTOR_URL)}>{PPT_EXTRACTOR_BUTTON}</button>
              </div>
            ) : null}
            </div>
            {capabilities && !capabilities.available ? <div className="twi-platform"><AlertTriangle /><div><b>PowerPoint import is available on macOS.</b><span>This first release uses the macOS rendering toolchain. Existing import runs remain readable here.</span></div></div> : !sources.length ? <div className="twi-source-actions"><button className="tw-btn tw-btn--primary" onClick={() => void chooseSources('files')}><FileInput /> Choose PowerPoint files</button><button className="tw-btn" onClick={() => void chooseSources('folder')}><FolderOpen /> Choose a folder</button></div> : (
              <div className="twi-import-form">
                <div className="twi-file"><FileInput /><div><b>{sources.length === 1 ? sources[0].fileName : `${sources.length} PowerPoint files`}</b><span>{sources.reduce((count, source) => count + source.slideCount, 0)} slides · {(sources.reduce((bytes, source) => bytes + source.bytes, 0) / 1_000_000).toFixed(1)} MB</span></div><div className="twi-source-more"><button className="tw-btn tw-btn--sm" type="button" onClick={() => void chooseSources('files', 'append')}><FilePlus2 /> Add more files</button><button className="tw-btn tw-btn--sm" type="button" onClick={() => void chooseSources('files', 'replace')}><RefreshCw /> Replace selection</button></div></div>
                {sources.length > 1 ? <div className="twi-batch-list">{sources.map((source) => {
                  const hasOverride = Object.prototype.hasOwnProperty.call(destinationOverrides, source.path)
                  const effectiveDestination = effectiveImportDestination(source.path, topicFolder, destinationOverrides)
                  const destinationLabel = effectiveDestination || 'Vault root'
                  return <div className="twi-batch-row" key={source.path}>
                    <div className="twi-batch-source"><span>{source.fileName}</span><small>{source.slideCount} slides</small></div>
                    <span className="twi-batch-destination" title={destinationLabel}>{hasOverride ? destinationLabel : `Default · ${destinationLabel}`}</span>
                    <button className="tw-btn tw-btn--sm" type="button" aria-label={`Choose destination for ${source.fileName}`} onClick={() => void chooseDestination(source.path)}><FolderOpen /> Choose folder</button>
                    {splitTitles[source.path] ? <small>{splitTitles[source.path].title} · {splitTitles[source.path].subtitle}</small>
                      : <SplitTalkTitleButton title={sourceTitle(source)} disabled={busy}
                        onSplit={(title, subtitle) => setSplitTitles(current => ({ ...current, [source.path]: { title, subtitle } }))} />}
                    {hasOverride ? <button className="tw-btn tw-btn--sm" type="button" aria-label={`Reset destination for ${source.fileName} to default`} onClick={() => setDestinationOverrides((current) => resetImportDestination(current, source.path))}><RotateCcw /> Reset to default</button> : null}
                  </div>
                })}</div> : null}
                <div className="twi-form-grid">
                  <label>Talk title<input disabled={sources.length > 1} value={sources.length > 1 ? 'Taken from each file name' : title} onChange={(event) => { setTitle(event.target.value); setSlug(slugify(event.target.value)) }} /></label>
                  {sources.length === 1 && <>
                    <label>Subtitle<input value={subtitle} disabled={busy} onChange={event => setSubtitle(event.currentTarget.value)} /></label>
                    <SplitTalkTitleButton title={title} subtitle={subtitle} disabled={busy}
                      onSplit={(title, subtitle) => { setTitle(title); setSubtitle(subtitle); setSlug(slugify(title)) }} />
                  </>}
                  <label>File name<input disabled={sources.length > 1} value={sources.length > 1 ? 'Generated for each talk' : slug} onChange={(event) => setSlug(slugify(event.target.value))} /></label>
                  <label>Destination folder<div className="twi-folder-input"><input value={topicFolder} onChange={(event) => setTopicFolder(event.target.value)} placeholder="Vault root" /><button className="tw-btn tw-btn--sm" type="button" onClick={() => void chooseDestination()}><FolderOpen /> Choose destination</button></div></label>
                  <label>Slides<input value={slideRange} onChange={(event) => setSlideRange(event.target.value)} placeholder="All, or 1-12, 16, 20-24" /></label>
                </div>
                <div className="twi-options"><Toggle label="Hidden" checked={settings.includeHidden} onChange={(value) => setSettings((current) => ({ ...current, includeHidden: value }))} /><Toggle label="Speaker notes" checked={settings.preserveNotes} onChange={(value) => setSettings((current) => ({ ...current, preserveNotes: value }))} /><Toggle label="Embedded media" checked={settings.extractMedia} onChange={(value) => setSettings((current) => ({ ...current, extractMedia: value }))} /></div>
                <button className="tw-btn tw-btn--primary twi-go" disabled={busy} onClick={() => void beginImport()}>{busy ? <LoaderCircle className="spin" /> : <Play />} {sources.length === 1 ? 'Import into TalkWeaver' : `Import ${sources.length} PowerPoint files into TalkWeaver`}</button>
              </div>
            )}
          </section>
          <aside className="twi-runs">
            <div className="section-title"><span>Recent imports</span><button className="tw-btn tw-btn--sm" onClick={() => void reloadRuns()}><RefreshCw /></button></div>
            {runs.length ? runs.map((run) => <button key={run.id} className="twi-run" onClick={() => run.status === 'failed' ? void resume(run.id) : void loadRun(run.id)}><span className={`dot ${run.status}`} /><div><b>{run.talk.title}</b><span>{statusLabel(run)} · {run.slides.length} slides</span></div>{run.status === 'failed' ? <Play /> : <ChevronLeft className="reverse" />}</button>) : <p className="muted">No imports yet.</p>}
          </aside>
        </main>
      ) : (
        <main className="twi-bench">
          <aside className="twi-rail">
            <div className="twi-runhead"><button className="tw-btn tw-btn--quiet tw-btn--icon tw-btn--sm" title="Back to imports" onClick={() => setDetail(null)}><ChevronLeft /></button><div><span>Inspection Bench</span><b>{detail.manifest.talk.title}</b></div><button className="tw-btn tw-btn--quiet tw-btn--icon tw-btn--sm" title="Reveal run" onClick={() => void window.tw.importer.revealRun(detail.manifest.id)}><FolderOpen /></button></div>
            <label className="twi-search"><Search /><input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search slides" /><kbd>⌘F</kbd></label>
            <div className="twi-filters">{(['all', 'flagged', 'fallback', 'failed'] as ImportSlideFilter[]).map((value) => <button key={value} className="tw-btn tw-btn--chip" aria-pressed={filter === value} onClick={() => setFilter(value)}>{value}</button>)}</div>
            <div className="twi-slide-list">{visible.map((slide) => <button key={slide.slideNumber} className={slide.slideNumber === selectedNumber ? 'selected' : ''} onClick={() => setSelectedNumber(slide.slideNumber)}><span>{slide.slideNumber}</span><div><b>{slide.title || `Slide ${slide.slideNumber}`}</b><small>{slide.decision.layout} · {slide.status}</small></div>{isFlaggedImportStatus(slide.status) ? <AlertTriangle /> : <Check />}</button>)}</div>
          </aside>

          {selectedSlide && draft ? <section className="twi-canvas">
            <div className="twi-compare">
              <figure><figcaption><span>Original PowerPoint</span><small>Ground truth</small></figcaption>{originalUrl ? <img src={originalUrl} alt={`Original slide ${selectedSlide.slideNumber}`} /> : <div className="twi-preview-empty"><ImageIcon /> Original render unavailable</div>}</figure>
              <figure><figcaption><span>TalkWeaver target</span><small>Compiled preview</small></figcaption>{compiledUrl ? <img src={compiledUrl} alt={`Compiled slide ${selectedSlide.slideNumber}`} /> : previewLoading ? <div className="twi-preview-empty"><LoaderCircle className="spin" /> Rendering preview…</div> : <div className="twi-preview-empty"><Sparkles /> Preview unavailable; Markdown remains editable</div>}</figure>
            </div>
            <div className="twi-editor-head"><div><span>Editable target Markdown</span><small>Deterministic candidate with your overrides</small></div><button className="tw-btn tw-btn--sm" onClick={() => setDraft((value) => value ? { ...value, representation: value.representation === 'candidate' ? 'fallback' : 'candidate', markdown: value.representation === 'candidate' ? selectedSlide.decision.fallbackMarkdown : selectedSlide.decision.candidateMarkdown } : value)}><RotateCcw /> Switch representation</button></div>
            <textarea value={draft.markdown} onChange={(event) => setDraft((value) => value ? { ...value, markdown: event.target.value } : value)} spellCheck={false} />
          </section> : <section className="twi-canvas empty">Select a slide.</section>}

          {selectedSlide && draft ? <aside className="twi-inspector">
            <div className="twi-inspector-title"><span>Slide {selectedSlide.slideNumber}</span><b>{selectedSlide.title}</b></div>
            <label>Title<input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
            <label>Layout<select value={draft.layout} onChange={(event) => setDraft({ ...draft, layout: event.target.value as ImportLayout })}>
              {IMPORT_LAYOUT_CHOICES.filter((choice) => choice.category == null).map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
              {!isImportLayout(draft.layout) ? <option value={draft.layout}>{draft.layout} (legacy)</option> : null}
              {IMPORT_LAYOUT_CATEGORIES.map((category) => <optgroup key={category} label={IMPORT_LAYOUT_CATEGORY_LABELS[category]}>
                {IMPORT_LAYOUT_CHOICES.filter((choice) => choice.category === category).map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
              </optgroup>)}
            </select></label>
            <label>Representation<select value={draft.representation} onChange={(event) => setDraft({ ...draft, representation: event.target.value as ImportRepresentation })}><option value="candidate">Native candidate</option><option value="fallback">Visual fallback</option></select></label>
            <section><h3>Deterministic evidence</h3>{selectedSlide.decision.basis.map((basis) => <p key={basis} className="twi-evidence"><Check /> {basis}</p>)}{selectedSlide.warnings.map((warning) => <p key={warning} className="twi-warning"><AlertTriangle /> {warning}</p>)}</section>
            <div className="twi-actions"><button className="tw-btn tw-btn--sm" onClick={() => void resetDraft()}><RotateCcw /> Reset <kbd>⌥R</kbd></button><button className="tw-btn tw-btn--primary" disabled={busy} onClick={() => void applyDraft()}><Check /> Apply <kbd>⌘↵</kbd></button></div>
            <section className="twi-cleanup"><h3><Bot /> Agent cleanup</h3><p>Build a self-contained evidence pack. An agent writes suggestions; you review every change here.</p><div className="twi-pass-list">{PASSES.map((pass) => <Toggle key={pass.id} label={pass.label} checked={cleanupPasses.has(pass.id)} onChange={(checked) => setCleanupPasses((current) => { const next = new Set(current); if (checked) next.add(pass.id); else next.delete(pass.id); return next })} />)}</div><Toggle label="Include this slide" checked={cleanupSlides.has(selectedSlide.slideNumber)} onChange={(checked) => setCleanupSlides((current) => { const next = new Set(current); if (checked) next.add(selectedSlide.slideNumber); else next.delete(selectedSlide.slideNumber); return next })} /><button className="tw-btn tw-btn--sm" onClick={() => void preparePack()}><Sparkles /> Generate cleanup pack</button>{pack ? <div className="twi-pack"><code>{pack.packDir}</code><div><button className="tw-btn tw-btn--sm" onClick={() => void navigator.clipboard.writeText(pack.packDir)}><Clipboard /> Copy</button><button className="tw-btn tw-btn--sm" onClick={() => void window.tw.importer.revealRun(detail.manifest.id)}><FolderOpen /> Reveal</button><button className="tw-btn tw-btn--sm" onClick={() => void refreshSuggestions()}><RefreshCw /> Refresh suggestions</button></div></div> : null}{suggestionErrors.map((message) => <p className="twi-warning" key={message}><AlertTriangle /> {message}</p>)}{suggestions.filter((item) => item.slideNumber === selectedSlide.slideNumber).map((suggestion) => <div className="twi-suggestion" key={`${suggestion.slideNumber}-${suggestion.category}`}><b>{suggestion.category}</b><p>{suggestion.rationale}</p><pre>{suggestion.markdown}</pre><button className="tw-btn tw-btn--sm" onClick={() => void applySuggestion(suggestion)}>Apply suggestion</button></div>)}</section>
          </aside> : <aside className="twi-inspector" />}
        </main>
      )}

      <KeyboardHelp isOpen={helpOpen} onClose={() => setHelpOpen(false)} view="importer" />
    </div>
  )
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }): JSX.Element {
  return <label className="twi-toggle"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} /><span aria-hidden="true" /><b>{label}</b></label>
}
