// One candidate in the Slide Scratchpad list (and the picture in the big preview): its thumbnail, badges,
// highlighted title, group tag, and the buttons that belong to its list.
import { useContext, useEffect, useState } from 'react'
import { highlightSegments, isFileProposal, TYPE_BADGE, type ScratchGroup, type ScratchItem } from '../../../../shared/scratchpad'
import { ScratchSlidePicture, ScratchSlidePictures } from './ScratchSlidePicture'
import { readSlides } from '../../../../shared/insert-section'
import { thumbUrl } from '../../lib/thumbUrl'
import { noteSourceThumbUnavailable, onThumbRegen, slidePictureFor, thumbRegenNonce } from '../../lib/scratchpadSourceThumbs'

export function Highlight({ text, terms }: { text: string; terms: readonly string[] }): JSX.Element {
  return <>{highlightSegments(text, terms).map((part, i) => (part.hit ? <mark key={i}>{part.text}</mark> : <span key={i}>{part.text}</span>))}</>
}

export function ItemBadges({ item, inTalk = false }: { item: ScratchItem; inTalk?: boolean }): JSX.Element {
  const type = item.kind === 'proposed' ? 'Proposed slide' : item.kind === 'slide' ? 'Picked slide' : item.fileKind === 'sketch' ? 'Sketch' : TYPE_BADGE[item.fileKind ?? 'pic']
  return <>
    <span className={`sp-badge sp-badge--type sp-badge--${item.fileKind === 'sketch' ? 'sketch' : item.kind}`}>{type}</span>
    {inTalk && <span className="sp-badge sp-badge--from">In talk</span>}
    {item.missing && <span className="sp-badge sp-badge--missing">File missing</span>}
  </>
}

export function slideTextLines(markdown: string): string[] {
  const body = readSlides(markdown).slides[0]?.content ?? ''
  return body.split('\n').map(line => line.replace(/^\s*(?:[-*+] |\d+[.)] )/, '').trim())
    .filter(line => line && !/^:::|^!\[/.test(line))
}

/** The picture for an item: a slide's rendered thumbnail, an agent picture or SVG as an image, and a tile
 *  for an HTML page (which only runs in the big preview, on request) or a file that is gone. */
export function ItemThumb({ item, big = false }: { item: ScratchItem; big?: boolean }): JSX.Element {
  const renderSlide = useContext(ScratchSlidePictures)
  const [failed, setFailed] = useState(false)
  const [nonce, setNonce] = useState(() => (item.slide ? thumbRegenNonce(item.slide.talkPath) : 0))
  // The source talk was rendered in the background: its pictures exist now, so try this one again.
  useEffect(() => onThumbRegen(() => {
    if (!item.slide) return
    const next = thumbRegenNonce(item.slide.talkPath)
    if (next !== nonce) { setNonce(next); setFailed(false) }
  }), [item.slide, nonce])
  const cls = `sp-thumb${big ? ' sp-thumb--big' : ''}`
  if (item.missing) return <div className={`${cls} sp-thumb--tile`}><span>File missing</span></div>
  const markdown = item.kind === 'proposed' ? item.slide?.markdown : item.sketchPreview
  if (markdown && renderSlide) return <ScratchSlidePicture markdown={markdown} cls={cls} />
  if (item.kind === 'proposed') {
    const lines = slideTextLines(item.slide?.markdown ?? '').slice(0, big ? 8 : 3)
    return <div className={`${cls} sp-thumb--proposal`}>{lines.length ? <ul>{lines.map((line, i) => <li key={i}>{line}</li>)}</ul> : <span>{big ? item.title : 'One large sentence'}</span>}</div>
  }
  if (item.kind === 'slide') {
    const slide = item.slide
    const pic = slide ? slidePictureFor(slide) : null
    if (slide && pic && !failed) {
      return <div className={cls}><img loading="lazy" decoding="async" key={nonce} src={thumbUrl(pic.talkSlug, pic.thumbKey, pic.vaultId)} alt="" draggable={false} onError={() => { setFailed(true); noteSourceThumbUnavailable(slide) }} /></div>
    }
    return <div className={`${cls} sp-thumb--text`}><span>{item.title}</span></div>
  }
  if (item.fileKind === 'sketch') return <div className={`${cls} sp-thumb--text`}><span>{item.contentText ? item.title : 'Empty sketch'}</span></div>
  if (item.fileKind === 'html') return <HtmlThumb item={item} cls={cls} />
  if (item.fileUrl && !failed) return <div className={cls}><img loading="lazy" decoding="async" src={item.fileUrl} alt="" draggable={false} onError={() => setFailed(true)} /></div>
  return <div className={`${cls} sp-thumb--tile`}><span>{failed ? 'Could not load' : 'Picture'}</span></div>
}

/** An HTML page's picture, captured once by the main process; the tile stands in until it exists. */
function HtmlThumb({ item, cls }: { item: ScratchItem; cls: string }): JSX.Element {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setUrl(null)
    void window.tw.scratchpad.htmlThumb?.(item.id).then((reply) => { if (live && reply.ok) setUrl(reply.url) }, () => undefined)
    return () => { live = false }
  }, [item.id, item.file])
  if (url) return <div className={cls}><img loading="lazy" decoding="async" src={url} alt="" draggable={false} onError={() => setUrl(null)} /></div>
  return <div className={`${cls} sp-thumb--tile`}><span>HTML page</span></div>
}

export function ScratchpadCard({ item, terms, ticked, selected, groupTag, onSelect, onTick, onOpen, onMoveBack, onRemoveMissing, onAdd, adding = false, insertedNote = null, inTalk = false }: {
  item: ScratchItem
  terms: readonly string[]
  ticked: boolean
  selected: boolean
  /** The group's name, shown under the title while the group filter is All items. */
  groupTag: ScratchGroup | null
  inTalk?: boolean
  onSelect: (event?: React.MouseEvent) => void
  onTick: () => void
  onOpen: () => void
  onMoveBack: () => void
  onRemoveMissing: () => void
  onAdd?: () => void
  adding?: boolean
  /** "Inserted · slide 8" once the item went into the talk (it stays here; inserting again is allowed). */
  insertedNote?: string | null
}): JSX.Element {
  const proposal = isFileProposal(item) ? item.slide.fileProposal : undefined
  const active = item.status === 'active'
  return (
    <div
      className={`sp-card${ticked ? ' is-checked' : ''}${selected ? ' is-selected' : ''}`}
      data-item-id={item.id}
      data-sketch-file={item.fileKind === 'sketch' ? item.file : undefined}
      draggable={active && !item.missing && item.fileKind !== 'sketch'}
      onDragStart={(event) => { event.dataTransfer.setData('application/x-tw-scratch-item', item.id); event.dataTransfer.effectAllowed = 'copy' }}
      role="button"
      tabIndex={0}
      aria-label={item.title}
      aria-pressed={selected || ticked}
      onClick={(event) => onSelect(event)}
      onDoubleClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter') { e.preventDefault(); onOpen() }
        else if (e.key === ' ') { e.preventDefault(); onSelect() }
      }}
    >
      <div className="sp-thumbwrap"><ItemThumb item={item} /></div>
      <div className="sp-card-body">
        <div className="sp-card-labels">
          <div className="sp-badges"><ItemBadges item={item} inTalk={inTalk} /></div>
          {active && <input type="checkbox" className="sp-tick" aria-label={`Select ${item.title}`} checked={ticked}
            onClick={(event) => event.stopPropagation()} onChange={onTick} />}
        </div>
        <div className="sp-card-title"><Highlight text={item.title} terms={terms} /></div>
        {item.fileKind === 'sketch' ? <div className="sp-card-context">{item.hasFileProposals ? 'Available in Proposed' : item.sketchUses?.some(use => use.ids.length) ? 'Broken into slides' : item.sketchUses?.length ? 'Reviewed for slides' : 'Not broken into slides yet'}</div>
          : proposal?.after ? <div className="sp-card-context">Requested after {proposal.after}</div>
          : proposal?.section ? <div className="sp-card-context">Requested section {proposal.section}</div>
          : item.kind === 'proposed' && !proposal ? <div className="sp-card-context">From {item.sourceSketchTitle ? `“${item.sourceSketchTitle}”` : item.slide?.sketchFile}</div>
          : item.kind === 'slide' ? <div className="sp-card-context">{item.batch.source === 'research' ? 'From research' : `From “${item.slide?.talkTitle}”`}</div>
          : item.file && <div className="sp-card-file"><Highlight text={item.file} terms={terms} /></div>}
        {groupTag && active && <div className="sp-grouptag">{groupTag.name}</div>}
        {active && onAdd && <div className="sp-card-actions">
          <button type="button" className="sp-btn sp-btn--sm" aria-label={`Add ${item.title} to the talk`} disabled={adding}
            onClick={event => { event.stopPropagation(); onAdd() }}>Add</button>
        </div>}
        {insertedNote && <div className="sp-inserted">{insertedNote}</div>}
        {!active && (
          <div className="sp-card-actions">
            <button type="button" className="sp-btn sp-btn--sm" onClick={(e) => { e.stopPropagation(); onMoveBack() }}>Move back</button>
          </div>
        )}
        {item.missing && (
          <div className="sp-card-actions">
            <button type="button" className="sp-btn sp-btn--sm" onClick={(e) => { e.stopPropagation(); onRemoveMissing() }}>Remove from Slide Scratchpad</button>
          </div>
        )}
      </div>
    </div>
  )
}
