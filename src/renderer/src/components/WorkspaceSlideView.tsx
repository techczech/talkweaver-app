import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Bookmark, Check, ChevronDown, ChevronLeft, ChevronRight, ClipboardPaste, Plus, StickyNote, Undo2 } from 'lucide-react'
import type { ProjectionRow } from '../../../preload/index'
import type { NotesEntry } from '../../../shared/objects/object-verbs'
import FixedDeckPreview from './FixedDeckPreview'
import { useLiveSlidePreview } from './useLiveSlidePreview'
import { authoringVideoPreview } from '../../../shared/video-marker-edits'
import { markerPreviewUrl, useMarkerPreviewRead, type useMarkerPreview } from './useMarkerPreview'
import { SEARCH_LOCATION, type TalkSearchHit } from '../lib/inTalkSearch'
import { SearchMatchText } from './TalkSearchPanel'
import type { SlideSearchPreviewMatch } from '../../../shared/authoring-search-runtime'
import type { PanelTry } from './RightPanelPictures'

interface Props {
  path: string
  searchHit?: TalkSearchHit
  outline: string
  markerPreview?: Pick<ReturnType<typeof useMarkerPreview>, 'frame' | 'available'>
  trying?: PanelTry | null
  applied?: string | null
  layoutGallerySlot?: (element: HTMLDivElement | null) => void
  onUndoDesign?: () => void
  onOpenReveal: () => void
  row: ProjectionRow | undefined
  index: number
  count: number
  pathwayNavigation?: { prev?: () => void; next?: () => void; empty: boolean }
  navigationShortcuts?: { previous: string; next: string }
  place: string
  notes: NotesEntry[]
  notesKey: string
  notesOpen: boolean
  onToggleNotes: () => void
  onNotesChange: (body: string, position: number, expectedHash?: string, leaving?: boolean) => string | null
  attachEditor: (el: HTMLDivElement | null) => void
  onTalkDetails: () => void
  editable: boolean
  emptySlide: boolean
  sourceRecovery: boolean
  slideKind?: { label: string; open: (anchor: { left: number; bottom: number }) => void }
  section?: { label: string; count: number; addFirst: () => void }
  subslides?: { title: string; notes?: string; select: () => void }[]
  addSubslide?: () => void
  subslide?: { title: string; thumb?: string }
  headingLine?: number | null
}

// WN1 / NT1 use Slide Focus's stage and the same scoped editor, with the editor under the stage.
export default function WorkspaceSlideView({
  path, outline, searchHit, markerPreview, trying, applied, layoutGallerySlot, onUndoDesign, onOpenReveal, row, index, count, pathwayNavigation, navigationShortcuts, place, notes, notesKey, notesOpen, onToggleNotes, onNotesChange,
  attachEditor, onTalkDetails, editable, emptySlide, sourceRecovery, slideKind, section, subslides, addSubslide, subslide, headingLine
}: Props) {
  const preview = useMemo(() => authoringVideoPreview(trying?.text ?? outline, headingLine ?? null), [trying?.text, outline, headingLine])
  const { previewUrl, previewErr, compiling } = useLiveSlidePreview(
    path, preview.text, row?.slide_id ?? '', 'workspace', subslide ? undefined : { headingLine: preview.headingLine, immediate: !!(trying || applied) }
  )
  const frame = useRef<HTMLIFrameElement>(null)
  const previewFrame = markerPreview?.frame ?? frame
  const readPlayback = useMarkerPreviewRead(previewFrame)
  const slideId = row?.slide_id
  const paintSearchHit = useCallback(() => {
    const match: SlideSearchPreviewMatch | null = searchHit && slideId ? {
      slideId, kind: searchHit.kind, ...searchHit.context, picture: searchHit.picture, row: searchHit.row
    } : null
    previewFrame.current?.contentWindow?.postMessage({ type: 'tw-preview-search-match', match }, '*')
  }, [previewFrame, searchHit, slideId])
  const frameLoaded = useCallback(() => {
    if (markerPreview) readPlayback()
    paintSearchHit()
  }, [markerPreview, readPlayback, paintSearchHit])
  useLayoutEffect(paintSearchHit, [paintSearchHit])
  const open = notesOpen || searchHit?.kind === 'notes'
  const showEmptySlide = editable && emptySlide
  const slideView = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (slideView.current) slideView.current.scrollTop = 0

  }, [path, layoutGallerySlot, row?.slide_id])
  useLayoutEffect(() => {
    if (editable) slideView.current?.querySelector<HTMLElement>('.workspace-slide-text .cm-content')?.focus({ preventScroll: true })
  }, [path, editable])
  return (
    <div className="workspace-slide-view" data-view="slide" data-layout-gallery={!!layoutGallerySlot || undefined} ref={slideView}>
      <div className="workspace-slide-content">
        <div className="workspace-slide-crumb">{place && `${place} · `}{subslide ? <strong>Subslide of “{subslide.title}”</strong> : index >= 0 && count > 0 && <strong>Slide {index + 1} of {count}</strong>}
          {pathwayNavigation && count > 0 && <div className="pathway-slide-nav" role="group" aria-label="Pathway slides">
            <button type="button" className="icon-btn" aria-label="Previous pathway slide" disabled={!pathwayNavigation.prev} onClick={pathwayNavigation.prev}
              title={navigationShortcuts && `Previous pathway slide (${navigationShortcuts.previous})`}><ChevronLeft size={16} aria-hidden /></button>
            <button type="button" className="icon-btn" aria-label="Next pathway slide" disabled={!pathwayNavigation.next} onClick={pathwayNavigation.next}
              title={navigationShortcuts && `Next pathway slide (${navigationShortcuts.next})`}><ChevronRight size={16} aria-hidden /></button>
          </div>}
        </div>
        {pathwayNavigation?.empty ? <p className="workspace-slide-message">No slides in this pathway.</p> : <>
        <div className="workspace-slide-stage" tabIndex={-1} aria-busy={compiling} data-search-match={searchHit?.kind} data-empty-slide={showEmptySlide || undefined} data-panel-trying={!!trying || undefined}>
          {!sourceRecovery && (subslide?.thumb ? <img className="tw-subslide-stage-image" src={subslide.thumb} alt="" />
              : previewUrl ? <FixedDeckPreview keepFrame title="Slide preview" src={markerPreview ? markerPreviewUrl(previewUrl) : previewUrl}
                  trying={trying} applying={applied} compiling={compiling} prioritisePreview
                  iframeRef={previewFrame} onFrameLoad={frameLoaded}
                  onOpenReveal={onOpenReveal} readOnly={!markerPreview?.available} /> : null)}
          {(sourceRecovery || (previewErr && !subslide?.thumb)) && <div
            className={previewUrl && !sourceRecovery ? 'tw-right-bar tw-try-chip' : 'workspace-slide-message'}
            role="status">This slide couldn’t be previewed.</div>}
          {showEmptySlide && (
            <div className="workspace-empty-preview" aria-hidden="true">
              <span>Slide title</span>
              <span>First point</span>
            </div>
          )}
          {trying && <div className="tw-right-bar is-trying tw-try-chip" role="status">
            Trying: {trying.label}. {trying.whatChanges && 'Changes the structure. '}Not applied.{layoutGallerySlot && ' Click it to keep'}
          </div>}
        </div>
        {searchHit && <div className="talk-search-location" role="status">
          {SEARCH_LOCATION[searchHit.kind]}{searchHit.row != null ? ` · row ${searchHit.row}` : ''} · <SearchMatchText hit={searchHit} />
        </div>}
        {applied && <div className="tw-right-bar" role="status"><Check size={15} />Applied: {applied}
            <button type="button" className="toolbar-btn" onClick={onUndoDesign}><Undo2 size={14} />Undo</button>
          </div>}
        {layoutGallerySlot && <div className="workspace-layout-gallery-slot" ref={layoutGallerySlot} />}
        <div className="workspace-slide-text" hidden={!!layoutGallerySlot}>
          <div className="workspace-slide-text-label">
            <strong>{sourceRecovery ? 'Talk text' : section ? section.label + ' name' : subslide ? 'Subslide text' : 'Slide text'}</strong>
            {editable && !sourceRecovery && slideKind && <button type="button" className="toolbar-btn workspace-slide-kind"
              aria-label={'Slide kind: ' + slideKind.label} aria-haspopup="menu"
              onClick={event => slideKind.open(event.currentTarget.getBoundingClientRect())}>
              {slideKind.label}<ChevronDown size={13} aria-hidden />
            </button>}
          </div>
          {editable ? (
            <>
              <div className="workspace-slide-input" data-empty-slide={showEmptySlide || undefined}>
                <div className="editor-portal-slot" ref={attachEditor} />
                {showEmptySlide && (
                  <div className="workspace-empty-text" aria-hidden="true">
                    <span>Slide title</span>
                    <span>First point</span>
                  </div>
                )}
              </div>
              {section && <div className="workspace-slide-paste-hint"><Bookmark size={14} />{section.count
                ? `This slide opens the ${section.label.toLowerCase()}. ${section.count} slide${section.count === 1 ? ' follows' : 's follow'} it.`
                : <button type="button" className="toolbar-btn" onClick={section.addFirst}>Add its first slide</button>}</div>}
              {subslides && <div className="tw-section-subslides">
                {subslides.map((pane, index) => <button type="button" key={index} onClick={pane.select}><span>{index + 1}</span><strong>{pane.title}</strong><small>Subslide</small><ChevronRight size={14} /></button>)}
                <button type="button" className="toolbar-btn" onClick={addSubslide}><Plus size={14} />New subslide</button>
              </div>}
              {!sourceRecovery && !subslides && <div className="workspace-slide-paste-hint"><ClipboardPaste size={14} /> Paste a picture or a table here with ⌘V, or drop a file.</div>}
              {!sourceRecovery && <div className="workspace-slide-notes">
                <button type="button" className="workspace-notes-toggle" onClick={onToggleNotes} aria-expanded={open}>
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}<StickyNote size={14} />
                  Speaker notes{!notes.length && <small>None yet</small>}<small>Only you see these</small>
                </button>
                <div hidden={!open}>
                  {(notes.length ? notes : [undefined]).map((note, index) =>
                    <SlideNote key={`${notesKey}:${index}`} note={note} index={index} count={notes.length}
                      onChange={onNotesChange} />)}
                </div>
              </div>}
            </>
          ) : (
            <div className="workspace-slide-paste-hint">
              {row ? <>{row.slide_id === 'deck-title' ? 'The first slide' : 'This slide'} is made from the talk’s details. <button className="toolbar-btn" onClick={onTalkDetails}>Edit talk details</button></>
                : 'Preparing the slide…'}
            </div>
          )}
        </div>
        </>}
      </div>
    </div>
  )
}

function SlideNote({ note, index, count, onChange }: {
  note: NotesEntry | undefined
  index: number
  count: number
  onChange: Props['onNotesChange']
}) {
  const [refused, setRefused] = useState<{ body: string; error: string } | null>(null)
  const [blankDraft, setBlankDraft] = useState('')
  useLayoutEffect(() => { setRefused(null); setBlankDraft('') }, [note?.hash])
  const removeEmptyNote = () => {
    setBlankDraft('')
    if (!note?.closed || note.body.trim() || refused) return
    const error = onChange('', index, note.hash, true)
    if (error) setRefused({ body: note.body, error })
  }
  return (
    <>
      <textarea aria-label={count > 1 ? `Speaker notes ${index + 1} of ${count}` : 'Speaker notes'}
        placeholder="What you want to say on this slide" value={refused?.body ?? note?.body ?? blankDraft}
        disabled={note?.closed === false}
        onBlur={removeEmptyNote}
        onKeyDown={event => {
          if (event.key === 'Escape' && !event.currentTarget.value.trim()) event.currentTarget.blur()
        }}
        onChange={event => {
          const body = event.currentTarget.value
          setBlankDraft(body.trim() ? '' : body)
          const error = onChange(body, index, note?.hash)
          setRefused(error ? { body, error } : null)
        }} />
      {refused && <div role="status">{refused.error}</div>}
    </>
  )
}
