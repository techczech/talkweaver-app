import ResearchTidySheet from './ResearchTidySheet'
import type { ResearchWriteOp } from '../../../shared/research'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Plus, Search, X } from 'lucide-react'
import { RESEARCH_SCOPES, RESEARCH_SCOPE_LABELS, RESEARCH_DRAG_TYPE, researchReference, researchSourceLabel, type ResearchItem, type ResearchScope, type ResearchUse } from '../../../shared/research'
import { eventMatchesEffectiveShortcut, liveShortcutLabel } from '../keymap/store'
import { notify } from '../lib/notify'
import { researchUsageKey } from '../../../shared/research-usage'
import ResearchPreview from './ResearchPreview'
import '../research-panel.css'

export type ResearchActions = Record<string, () => void>
interface Props {
  talkDir: string
  panelOpen: boolean
  pickerOpen: boolean
  refresh: number
  highlightedFile?: string | null
  registerActions: (actions: ResearchActions) => void
  onCommand: (id: string) => void
  onClosePanel: () => void
  onClosePicker: () => void
  onOpenPanel: () => void
  onCapture: (drop?: { body: string; artefact?: string }) => void
  onRevealFolder: () => void
  onInsert: (item: ResearchItem, slide: boolean) => Promise<boolean>
  onJump: (use: ResearchUse) => void
  uses: ReadonlyMap<string, ResearchUse[]>
  readingFile?: string
  onRead: (item: ResearchItem) => void
  onHydrate: (item: ResearchItem) => void
  /** The sidebar's Research tab body: the panel is drawn into it (R11a). undefined = drawn in place; null = tab not up yet. */
  host?: HTMLElement | null
}
const usageLabel = (uses: readonly ResearchUse[]): string => uses.length ? `Used in ${uses.length} slide${uses.length === 1 ? '' : 's'}` : 'Not used yet'
const noUses: ResearchUse[] = []
const dateLabel = (value: string): string => {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}
export default function ResearchPanel(props: Props) {
  const { talkDir, panelOpen, pickerOpen, refresh, onCommand } = props
  const [query, setQuery] = useState(''), [scope, setScope] = useState<ResearchScope>('talk')
  const [items, setItems] = useState<ResearchItem[]>([]), [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<ResearchItem | null>(null)
  const [loading, setLoading] = useState(false), [error, setError] = useState(''), [skipped, setSkipped] = useState(0), [limited, setLimited] = useState(false)
  const searchSerial = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)
  const [tidy, setTidy] = useState<ResearchWriteOp | null>(null), [menu, setMenu] = useState(false)
  const [retry, setRetry] = useState(0), [busy, setBusy] = useState(false)
  const pickerInput = useRef<HTMLInputElement>(null), panelInput = useRef<HTMLInputElement>(null)
  const sourceTarget = useRef<string | null>(null), useTarget = useRef<ResearchUse | null>(null)
  const active = items.find(item => item.file === selected) ?? null
  const item = detail?.file === active?.file ? detail : active
  const local = !!item && (item.inCurrentTalk ?? item.project === talkDir) && !item.archive
  const visible = panelOpen || pickerOpen
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    setLoading(true); setError('')
    const requestId = `search-${++searchSerial.current}`
    const timer = setTimeout(() => {
      const request = scope === 'talk' && !query.trim() ? window.tw.research.list({ talkDir }) : window.tw.research.search({ talkDir, query, scope, requestId })
      void request.then(reply => {
        if (cancelled) return
        setLoading(false)
        if (!reply.ok) { setError(reply.error.message); setItems([]); return }
        setItems(reply.items); setSkipped(reply.skipped); setLimited(reply.limited)
        setSelected(current => props.highlightedFile && reply.items.some(i => i.file === props.highlightedFile) ? props.highlightedFile : reply.items.some(i => i.file === current) ? current : reply.items[0]?.file ?? null)
      }).catch(() => { if (!cancelled) { setLoading(false); setError('Research could not be loaded. Try again.'); setItems([]) } })
    }, query.trim() ? 180 : 0)
    return () => { cancelled = true; clearTimeout(timer); window.tw.research.cancelUsage(requestId) }
  }, [talkDir, query, scope, refresh, retry, visible])
  useEffect(() => {
    setDetail(null)
    if (!active || active.archive) return
    let cancelled = false
    void window.tw.research.list({ talkDir: active.project, file: active.file }).then(reply => {
      if (!cancelled) {
        if (reply.ok) {
          const result = reply.items[0] ? { ...reply.items[0], inCurrentTalk: active.inCurrentTalk ?? active.project === talkDir } : null
          setDetail(result)
          if (result) props.onHydrate(result)
        }
        else setError(reply.error.message)
      }
    }).catch(() => { if (!cancelled) setError('This research item could not be opened. Try again.') })
    return () => { cancelled = true }
  }, [active?.file, refresh, retry])
  useEffect(() => { if (pickerOpen) pickerInput.current?.focus() }, [pickerOpen])
  useEffect(() => { if (panelOpen && !pickerOpen) panelInput.current?.focus() }, [panelOpen, props.host])
  useEffect(() => {
    if (!visible) return
    const row = document.querySelector(`.research-${pickerOpen ? 'picker' : 'panel'} [aria-selected="true"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [selected, visible, pickerOpen])
  const move = (delta: number): void => {
    const index = Math.max(0, items.findIndex(i => i.file === selected))
    const next = Math.max(0, Math.min(items.length - 1, index + delta))
    setSelected(items[next]?.file ?? null)
    if (listRef.current?.contains(document.activeElement)) listRef.current.querySelectorAll<HTMLElement>('[data-file]')[next]?.focus()
  }
  const insert = async (slide: boolean): Promise<void> => {
    if (!item || busy || item.archive) return
    setBusy(true)
    try {
      if (!local) {
        const copied = await window.tw.research.write('insertHere', { file: item.file })
        if (!copied.ok) { notify(copied.error.message, 'error', 'research-insert'); return }
        props.onClosePicker(); setRetry(n => n + 1); return
      }
      if (await props.onInsert(item, slide) && pickerOpen) props.onClosePicker() }
    catch { notify('This research item could not be inserted. Try again.', 'error', 'research-insert') }
    finally { setBusy(false) }
  }
  const reveal = (file: string): void => {
    void window.tw.research.revealSource(file).then(reply => { if (!reply.ok) notify(reply.error.message, 'error', 'research-reveal') }).catch(() => notify('The source could not be revealed. Try again.', 'error', 'research-reveal'))
  }
  const openSource = (source: string): void => {
    const value = source.replace(/^url:/, '')
    if (/^https?:\/\//i.test(value)) void window.tw.shell.openExternal(value)
    else if (source.startsWith('file:')) { const path = source.slice(5); reveal(path.startsWith('/') ? path : `${item?.project}/${path}`) }
    else if (!/^[a-z][a-z\d+.-]*:/i.test(source) && item?.project) {
      // Relative file sources resolve in main through the existing safe reveal path.
      reveal(source.startsWith('/') ? source : `${item.project}/research/${source}`)
    }
  }
  const openReader = (entry: ResearchItem): void => {
    props.onOpenPanel()
    props.onRead(entry)
  }
  const usesFor = (entry: ResearchItem): ResearchUse[] => props.uses.get(researchUsageKey(entry.file, window.twMacInset === true)) ?? noUses
  const actions: ResearchActions = {
    ...Object.fromEntries([['rename', 'rename'], ['change-kind', 'kind'], ['delete', 'delete'], ['move', 'move'], ['copy', 'copy']].map(([id, op]) => [`research-${id}`, () => { if (local) { setMenu(false); setTidy(op as ResearchWriteOp) } }])),
    'research-insert-here': () => { void insert(false) },
    'research-insert': () => { void insert(false) },
    'research-make-slide': () => { void insert(true) },
    'research-copy-reference': () => { if (item) void navigator.clipboard.writeText(local ? researchReference(item) : `${item.title} — ${item.file}`).catch(() => notify('The reference could not be copied. Try again.', 'error')) },
    'research-open': () => { if (item) openReader(item) },
    'research-reveal': () => { if (item) reveal(!local && item.project ? item.project : item.file) },
    'research-source': () => { const source = sourceTarget.current ?? item?.sources[0]; if (source) openSource(source); sourceTarget.current = null },
    'research-used-in': () => { const target = useTarget.current ?? (item ? usesFor(item)[0] : undefined); if (target) props.onJump(target); useTarget.current = null },
    'research-next': () => move(1), 'research-previous': () => move(-1),
    'research-scope': () => setScope(current => RESEARCH_SCOPES[(RESEARCH_SCOPES.indexOf(current) + 1) % RESEARCH_SCOPES.length]),
    'research-scope-talk': () => setScope('talk'), 'research-scope-research': () => setScope('research'), 'research-scope-everything': () => setScope('everything'),
    'research-close': () => pickerOpen ? props.onClosePicker() : props.onClosePanel(),
    'research-retry': () => setRetry(n => n + 1)
  }
  useLayoutEffect(() => { props.registerActions(actions); return () => props.registerActions({}) })
  useEffect(() => {
    if (!visible) return
    const onKey = (event: KeyboardEvent): void => {
      if (tidy || (event.target as Element)?.closest('.research-actions, .research-detail')) return
      if (!pickerOpen && !(event.target as Element)?.closest('.research-list, .research-search input')) return
      for (const id of ['previous', 'next', 'insert', 'make-slide', 'open', 'scope', 'close']) {
        if (!eventMatchesEffectiveShortcut(event, `research.${id}`, `research-${id}`)) continue
        event.preventDefault(); event.stopImmediatePropagation(); onCommand(`research-${id}`); return
      }
    }
    // shortcut-id: research.previous research.next research.insert research.make-slide research.open research.scope research.close
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  if (!visible) return null
  const sourceButton = (source: string, index: number): JSX.Element => <button type="button" className="research-link" key={index} onClick={() => { sourceTarget.current = source; onCommand('research-source') }}>{researchSourceLabel(source)}</button>
  const used = item ? usesFor(item) : noUses
  const readerOpen = Boolean(props.readingFile && !pickerOpen)
  const inspector = item && <section className="research-detail" aria-label="Research item preview">
    <div className="research-detail-title"><span className={`research-kind research-kind--${item.kind}`}>{item.kind}</span><h3>{item.title}</h3></div>
    {!local && <p className="research-project">{item.projectTitle} · Read-only preview</p>}
    <div className="research-sources">{item.sources.map(sourceButton)}</div>
    {!readerOpen && <ResearchPreview item={item} onSource={source => { sourceTarget.current = source; onCommand('research-source') }} />}
    <div className={`research-uses${!used.length ? ' is-unused' : ''}`}>
      <b>{item.archive ? 'Archive result' : usageLabel(used)}</b>
      {used.map(use => <button className="research-link" type="button" key={`${use.file}:${use.slideLine}`} onClick={() => { useTarget.current = use; onCommand('research-used-in') }}>{`Slide ${use.slideNumber ?? 1} “${use.slideTitle}”`}</button>)}
    </div>
    {!readerOpen && item.prompt && <details><summary>Prompt and capture details</summary><p>{item.prompt}</p><p>{dateLabel(item.created)} · {item.by}</p></details>}
    <div className="research-actions">
      {local && !readerOpen && <button type="button" onClick={() => onCommand('research-open')}>Open</button>}
      {local ? <><button type="button" className="research-primary" disabled={busy} onClick={() => onCommand('research-insert')}>Insert</button><button type="button" disabled={busy} onClick={() => onCommand('research-make-slide')}>Make slide</button><button type="button" onClick={() => onCommand('research-copy-reference')}>Copy reference</button></>
        : <>{!item.archive && <button type="button" disabled={busy} onClick={() => onCommand('research-insert-here')}>Insert here</button>}<button type="button" onClick={() => onCommand('research-open')}>Open</button><button type="button" onClick={() => onCommand('research-reveal')}>{item.project ? 'Reveal talk' : 'Reveal'}</button></>}
      {local && <div className="research-tidy-menu"><button type="button" aria-label="Tidy research" aria-expanded={menu} onClick={() => setMenu(value => !value)}>…</button>{menu && <div role="group" aria-label="Tidy research actions">{[['rename', 'Rename…'], ['change-kind', 'Change kind…'], ['delete', 'Delete…'], ['move', 'Move to another talk…'], ['copy', 'Copy to another talk…']].map(([id, label]) => <button key={id} type="button" onClick={() => onCommand(`research-${id}`)}>{label}</button>)}</div>}</div>}
    </div>
  </section>
  const content = (picker: boolean): JSX.Element => <>
    <header className="research-head"><BookOpen size={16}/><b>Research</b>{!picker && <button type="button" onClick={() => props.onCapture()}><Plus size={13}/> Capture</button>}<button type="button" className="research-close" aria-label="Close research" onClick={() => onCommand('research-close')}><X size={16}/></button></header>
    <div className="research-search"><label><Search size={15}/><input ref={picker ? pickerInput : panelInput} value={query} placeholder="Search research by meaning" aria-label="Search research" onChange={event => setQuery(event.target.value)} /></label>
      <div className="research-scopes" role="group" aria-label="Research scope">{RESEARCH_SCOPES.map(value => <button key={value} type="button" aria-pressed={scope === value} onClick={() => onCommand(`research-scope-${value}`)}>{RESEARCH_SCOPE_LABELS[value]}</button>)}</div>
    </div>
    {scope === 'everything' && <p className="research-status">Everything: not in the scope now</p>}
    {scope !== 'talk' && items.some(entry => entry.project && !(entry.inCurrentTalk ?? entry.project === talkDir)) && <p className="research-status">{items.filter(entry => entry.project && !(entry.inCurrentTalk ?? entry.project === talkDir)).length} results in other talks</p>}
    {picker && <p className="research-status">{Math.max(0, items.findIndex(entry => entry.file === selected) + 1)} of {items.length} items</p>}
    {error && <div className="research-error" role="alert">{error}<button type="button" onClick={() => onCommand('research-retry')}>Try again</button></div>}
    {loading && <p className="research-status" role="status">Loading research…</p>}
    {!loading && !error && !items.length ? scope === 'talk' && !query.trim() ? <div className="research-empty"><BookOpen size={28}/><h3>Nothing collected for this talk yet</h3><p>Research keeps the evidence, tables, charts and search results you gather for this talk. Select text and capture it, drop a file here, or press Capture.</p><button type="button" className="research-primary" onClick={() => props.onCapture()}>Capture to research</button><button type="button" onClick={props.onRevealFolder}>Reveal research folder</button></div> : <p className="research-empty">No results in {RESEARCH_SCOPE_LABELS[scope]}</p>
      : <div className={`research-body${readerOpen ? " research-body--reading" : ""}`}><div ref={listRef} className="research-list" role="listbox" aria-label="Research items">{items.map(entry => <button data-file={entry.file} key={entry.file} type="button" role="option" aria-selected={entry.file === selected} className={`research-row${entry.file === selected ? ' is-selected' : ''}`} tabIndex={entry.file === selected ? 0 : -1} draggable={(entry.inCurrentTalk ?? entry.project === talkDir) && !entry.archive} onDragStart={event => { event.dataTransfer.effectAllowed = 'copy'; event.dataTransfer.setData(RESEARCH_DRAG_TYPE, entry.file) }} onClick={() => { setSelected(entry.file); if (!picker) openReader(detail?.file === entry.file ? detail : entry) }}>
        <span className="research-row-title"><span className={`research-kind research-kind--${entry.kind}`}>{entry.kind}</span><strong>{entry.title}</strong>{!entry.archive && <span className={`research-used${!usesFor(entry).length ? ' is-unused' : ''}`}>{usageLabel(usesFor(entry))}</span>}</span><span className="research-preview">{entry.preview}</span>
        {scope !== 'talk' && <span className="research-project">{entry.projectTitle}</span>}
        <span className="research-row-meta"><span>{dateLabel(entry.created)}</span><span>{entry.sources[0] ? researchSourceLabel(entry.sources[0]) : ''}</span></span>
      </button>)}</div>{inspector}</div>}
    {(skipped > 0 || limited) && <p className="research-status">{skipped > 0 ? `${skipped} unreadable item${skipped === 1 ? '' : 's'} skipped. ` : ''}{limited ? 'Showing a limited result set. Narrow your search.' : ''}</p>}
    {picker && <footer className="research-picker-foot">{[['previous','↑'],['next','↓'],['insert','Insert at cursor'],['make-slide','Make slide'],['open','Open panel'],['scope','Change scope'],['close','Close']].map(([id, title]) => <span key={id}><kbd>{liveShortcutLabel(`research.${id}`)}</kbd> {title}</span>)}</footer>}
  </>
  const asideEl = <aside className="research-panel" aria-label="Research" onDragOver={event => { if (event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes('text/plain')) event.preventDefault() }} onDrop={event => {
    if (event.dataTransfer.types.includes(RESEARCH_DRAG_TYPE)) return
    const file = event.dataTransfer.files[0], body = event.dataTransfer.getData('text/plain')
    if (!file && !body) return
    event.preventDefault(); event.stopPropagation()
    props.onCapture({ body, ...(file ? { artefact: window.tw.asset.pathForFile(file) } : {}) })
  }}>{content(false)}</aside>
  return <>{tidy && item && <ResearchTidySheet key={`${item.file}:${tidy}`} item={item} op={tidy} onClose={() => { setTidy(null); panelInput.current?.focus() }} onDone={() => { setTidy(null); setDetail(null); setRetry(n => n + 1) }}/>} {panelOpen && !pickerOpen && (props.host === undefined ? asideEl : props.host ? createPortal(asideEl, props.host) : null)}{pickerOpen && <div className="research-picker-overlay"><div className="research-picker" role="dialog" aria-modal="true" aria-label="Find in research">{content(true)}</div></div>}</>
}
