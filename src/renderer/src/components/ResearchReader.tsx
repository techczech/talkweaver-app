import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Archive, Minus, Plus } from 'lucide-react'
import { renderInline } from '../../../../compiler/scripts/lib/00-inline-render.mjs'
import { createStepHtmlSanitiser } from '../../../shared/work-step-html'
import { researchSourceLabel, researchWebUrl, type ResearchItem } from '../../../shared/research'
import { literalResearchText, researchPartLabels, researchParts, researchSelectionTable, type ResearchListEntry, type ResearchPart } from '../../../shared/research-parts'
import ModeBack from './ModeBack'
import '../research-reader.css'

interface Props {
  item: ResearchItem
  slideNumber: number
  uses: number
  onBack(): void
  onSource(source: string): void
  previewWeb(url: string, picture: boolean): Promise<string | null>
  onSend(part: ResearchPart, scratchpad: boolean, onCapture: () => void): Promise<string | null>
  numberOf(id: string): number | undefined
  onShow(id: string): void
}

const SIZE_KEY = 'tw-research-reader-size'
const SIZES = [0.9375, 1.0625, 1.1875, 1.375, 1.625]
const initialSize = (): number => {
  const value = localStorage.getItem(SIZE_KEY)
  const index = value === null ? 1 : Number(value)
  return Number.isInteger(index) && index >= 0 && index < SIZES.length ? index : 1
}

function textWithin(range: Range, element: Element): string {
  const clip = range.cloneRange()
  if (!element.contains(clip.startContainer)) clip.setStart(element, 0)
  if (!element.contains(clip.endContainer)) clip.setEnd(element, element.childNodes.length)
  return clip.toString().trim()
}

function selectedPart(part: ResearchPart, range: Range, content: Element): ResearchPart | null {
  const text = range.toString().trim()
  if (!text) return null
  if (part.kind === 'quote') return { kind: 'quote', text, cite: part.cite, literal: true }
  if (part.kind === 'link') return part
  if (part.kind === 'list') {
    const entries = [...content.querySelectorAll('[data-list-text]')].filter(el => range.intersectsNode(el))
      .map(el => ({ text: textWithin(range, el) })).filter(entry => entry.text)
    const markdown = entries.map((entry, i) => `${part.ordered ? (i + 1) + '.' : '-'} ${literalResearchText(entry.text)}`).join('\n')
    return markdown ? { ...part, items: entries, markdown } : null
  }
  if (part.kind === 'table') {
    const rows = [...content.querySelectorAll('tr')].map(row => [...row.cells].map(cell => range.intersectsNode(cell) ? textWithin(range, cell) : ''))
    const columns = rows[0]?.map((_, i) => i).filter(i => rows.some(row => row[i])) ?? []
    const selectedRows = rows.filter(row => row.some(Boolean)).map(row => columns.map(i => row[i] ?? ''))
    const [header, ...data] = selectedRows
    if (!header?.length || !data.length) return { kind: 'text', text, literal: true }
    return researchSelectionTable(header, data)
  }
  if (part.kind === 'text' && part.format === 'code') return { ...part, text: range.toString() }
  return { kind: 'text', text, literal: true }
}

function RemotePreview({ url, picture, label, load, clickToLoad = false }: {
  url: string; picture: boolean; label: string; load(url: string, picture: boolean): Promise<string | null>; clickToLoad?: boolean
}) {
  const [image, setImage] = useState<string | null>()
  const [requested, setRequested] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const loadRef = useRef(load)
  loadRef.current = load
  useEffect(() => {
    const element = host.current
    if (!element || (clickToLoad && !requested)) return
    setImage(undefined)
    let cancelled = false
    const fetchPreview = (): void => {
      void loadRef.current(url, picture).then(result => { if (!cancelled) setImage(result) }, () => { if (!cancelled) setImage(null) })
    }
    if (requested) {
      fetchPreview()
      return () => { cancelled = true }
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      fetchPreview()
    })
    observer.observe(element)
    return () => { cancelled = true; observer.disconnect() }
  }, [url, picture, clickToLoad, requested])
  return <div ref={host} className="research-reader-remote">
    {clickToLoad && !requested ? <button type="button" className="tw-btn tw-btn--secondary" onClick={() => setRequested(true)}>Load picture</button>
      : image ? <img src={image} alt={label} /> : <p role="status">{image === undefined ? 'Loading preview…' : 'Preview unavailable'}</p>}
  </div>
}

export default function ResearchReader({ item, slideNumber, uses, onBack, onSource, previewWeb, onSend, numberOf, onShow }: Props) {
  const sanitise = useMemo(() => createStepHtmlSanitiser(window), [])
  const parts = useMemo(() => researchParts(item), [item])
  const remotePictures = parts.filter(part => part.kind === 'picture' && !part.artefact && researchWebUrl(part.target)).length
  const captured = Date.parse(item.created)
  const [size, setSize] = useState(initialSize)
  const [selection, setSelection] = useState<{ index: number; part: ResearchPart; key: string } | null>(null)
  const [results, setResults] = useState<Record<string, { id: string | null }>>({})
  const [busy, setBusy] = useState(false)
  const [capturing, setCapturing] = useState<string | null>(null)
  const inFlight = useRef(false)
  const reader = useRef<HTMLElement>(null)
  useLayoutEffect(() => { reader.current?.querySelector<HTMLButtonElement>('[data-mode-back]')?.focus() }, [])
  useEffect(() => {
    const update = (): void => {
      const sel = document.getSelection()
      const range = sel?.rangeCount ? sel.getRangeAt(0) : null
      const from = range?.startContainer.parentElement?.closest('[data-research-part-content]')
      const to = range?.endContainer.parentElement?.closest('[data-research-part-content]')
      if (!range || range.collapsed || !from || from !== to || !reader.current?.contains(from)) { setSelection(null); return }
      const index = Number((from as HTMLElement).dataset.researchPartContent)
      const part = parts[index] && selectedPart(parts[index], range, from)
      const text = range.toString().trim()
      setSelection(part ? { index, part, key: `selection:${index}:${text}` } : null)
    }
    if (item.archive) return
    document.addEventListener('selectionchange', update)
    return () => document.removeEventListener('selectionchange', update)
  }, [parts, item.archive])
  const setTextSize = (index: number): void => { setSize(index); localStorage.setItem(SIZE_KEY, String(index)) }
  const inline = (text: string): JSX.Element => <span dangerouslySetInnerHTML={{ __html: sanitise(renderInline(text)).html }} />
  const list = (entries: ResearchListEntry[], ordered: boolean): ReactNode => {
    const Tag = ordered ? 'ol' : 'ul'
    return <Tag>{entries.map((entry, i) => <li key={i}><span data-list-text>{inline(entry.text)}</span>
      {!!entry.children?.length && list(entry.children, entry.children.some(child => child.ordered))}</li>)}</Tag>
  }
  const send = async (part: ResearchPart, key: string, scratchpad: boolean): Promise<void> => {
    if (item.archive || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      const id = await onSend(part, scratchpad, () => setCapturing(key))
      if (id) setResults(current => ({ ...current, [scratchpad ? `scratch:${key}` : key]: { id: scratchpad ? null : id } }))
    } finally { inFlight.current = false; setCapturing(null); setBusy(false) }
  }
  const actions = (part: ResearchPart, key: string, selected = false): JSX.Element => {
    const id = results[key]?.id
    const number = id ? numberOf(id) : undefined
    const scratch = results[`scratch:${key}`]
    return <div className={selected ? 'research-reader-selection' : 'research-reader-actions'} role="group"
      aria-label={selected ? 'Selected text actions' : undefined} onMouseDown={selected ? event => event.preventDefault() : undefined}>
      {id && number !== undefined
        ? <button type="button" className="tw-btn tw-btn--secondary" onClick={() => onShow(id)}>Slide {number} in this talk · Show</button>
        : <button type="button" className="tw-btn tw-btn--secondary research-reader-make" disabled={busy} onClick={() => void send(part, key, false)}>
          <Plus size={14} aria-hidden />
          {capturing === key ? 'Capturing…' : `Make ${researchPartLabels[part.kind]} slide${selected ? ' from selection' : ''}`}
        </button>}
      <button type="button" className="tw-btn tw-btn--secondary" disabled={busy || !!scratch} onClick={() => void send(part, key, true)}>
        <Archive size={13} aria-hidden /> {scratch ? 'In Scratchpad' : selected ? 'Put selection in Scratchpad' : 'Put in Scratchpad'}
      </button>
    </div>
  }
  const block = (part: ResearchPart): ReactNode => {
    switch (part.kind) {
      case 'quote': return <blockquote>{(part.paragraphs ?? [part.text]).map((line, i) => <p key={i}>{inline(line)}</p>)}
        {part.cite && <cite>{inline(part.cite)}</cite>}</blockquote>
      case 'list': return list(part.items, part.ordered)
      case 'table': return <div className="research-reader-table"><table><thead><tr>{part.header.map((cell, i) => <th key={i} scope="col">{inline(cell)}</th>)}</tr></thead>
        <tbody>{part.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td key={j}>{inline(cell)}</td>)}</tr>)}</tbody></table></div>
      case 'picture': {
        const src = part.artefact?.data
        const url = researchWebUrl(part.target)
        return <figure>{src ? <img src={src} alt={part.text} loading="lazy" /> : url
          ? <RemotePreview key={url} url={url} picture label={part.text} load={previewWeb} clickToLoad={remotePictures > 6} /> : <span>Picture unavailable</span>}
          {(part.caption || part.text) && <figcaption>{part.caption ?? part.text}</figcaption>}</figure>
      }
      case 'link': {
        const url = researchWebUrl(part.target)
        const page = part.artefact?.data
        return <>
          {part.text && part.text !== url && <b>{part.text}</b>}
          {url && <a href={url}>{url}</a>}
          {page !== undefined ? <iframe title={part.text || 'Embedded research page'} sandbox="" referrerPolicy="no-referrer"
            srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><body>${sanitise(page).html}</body>`} />
            : part.embedded && (url ? <RemotePreview url={url} picture={false} label="Embedded research page" load={previewWeb} /> : <p>Embedded page unavailable</p>)}
        </>
      }
      case 'text': return part.format === 'code' ? <pre>{part.text}</pre> : part.format === 'heading' ? <h2>{inline(part.text)}</h2> : <p>{inline(part.text)}</p>
    }
  }
  return <section ref={reader} className={`research-reader${item.archive ? ' research-reader--archive' : ''}`} aria-label="Research reader"
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onBack() } }}>
    <header className="research-reader-header">
      <div className="research-reader-nav">
        <ModeBack talkTitle={`slide ${slideNumber}`} onBack={onBack} />
        <div className="research-reader-size" role="group" aria-label="Text size">
          <span>Text size</span>
          <button type="button" className="tw-btn tw-btn--secondary" aria-label="Smaller text" disabled={size === 0} onClick={() => setTextSize(size - 1)}><Minus size={14} /></button>
          <button type="button" className="tw-btn tw-btn--secondary" aria-label="Larger text" disabled={size === SIZES.length - 1} onClick={() => setTextSize(size + 1)}><Plus size={14} /></button>
        </div>
      </div>
      <div className="research-reader-title"><span className={`research-kind research-kind--${item.kind}`}>{item.kind}</span><h1>{item.title}</h1></div>
      {item.archive ? <p>From your archive — read only</p> : <p>
        {Number.isFinite(captured) && `Captured ${new Date(captured).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} · `}
        {uses ? `Used in ${uses} slide${uses === 1 ? '' : 's'}` : 'Not used in this talk yet'}
      </p>}
    </header>
    <div className="research-reader-scroll" style={{ fontSize: `${SIZES[size]}rem` }}
      onClick={event => {
        const anchor = (event.target as Element).closest('a')
        if (anchor) { event.preventDefault(); onSource(anchor.getAttribute('href') ?? '') }
      }}>
      {parts.map((part, index) => <section key={index} className={`research-reader-part research-reader-part--${part.kind}`} aria-label={researchPartLabels[part.kind]}>
        <div className="research-reader-content" data-research-part-content={index}>{block(part)}</div>
        {!item.archive && actions(part, String(index))}
        {!item.archive && selection?.index === index && actions(selection.part, selection.key, true)}
      </section>)}
      {!parts.length && <p>This research item has no content to read.</p>}
      {item.sources.some(source => !researchWebUrl(source)) && <div className="research-reader-sources">
        {item.sources.filter(source => !researchWebUrl(source)).map((source, i) => <button key={i} type="button" className="tw-btn tw-btn--secondary" onClick={() => onSource(source)}>{researchSourceLabel(source)}</button>)}
      </div>}
    </div>
  </section>
}
