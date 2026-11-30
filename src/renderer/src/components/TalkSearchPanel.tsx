import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { ArrowLeftRight, ChevronDown, ChevronUp, GripVertical, Image as Picture, Maximize2, Minus, Search, X } from 'lucide-react'
import { liveShortcutLabel } from '../keymap/store'
import { surfaceKey } from '../keymap/surfaceKeys'
import { SEARCH_LOCATION, type PreparedTalkSearch, type TalkSearchHit, type TalkSearchOptions } from '../lib/inTalkSearch'
import { useSlideQuery } from '../lib/slideSearch'
import './talk-search-panel.css'

export const FIND_ACTIONS = [
  'talk-search-move-next', 'talk-search-move-previous', 'talk-search-go', 'talk-search-go-previous'
] as const
export type FindAction = typeof FIND_ACTIONS[number]
export type SearchAction = FindAction | 'search-next' | 'search-previous'
type Position = { x: number; y: number }
const POSITION_KEY = 'tw-talk-search-position'
const EDGE = 8
const RESULT_LIMIT = 200
const FILTERS = ['All', 'Text', 'Notes', 'Pictures', 'Tables and objects'] as const
type Filter = typeof FILTERS[number]

export function readTalkSearchPosition(): Position | null {
  try {
    const position = JSON.parse(localStorage.getItem(POSITION_KEY) ?? 'null')
    return position && Number.isFinite(position.x) && Number.isFinite(position.y) ? position : null
  } catch { return null }
}

function category(kind: TalkSearchHit['kind']): Exclude<Filter, 'All'> {
  if (kind.startsWith('picture-')) return 'Pictures'
  if (kind === 'notes') return 'Notes'
  if (kind === 'title' || kind === 'body' || kind === 'comment') return 'Text'
  return 'Tables and objects'
}

export function SearchMatchText({ hit, full = false }: { hit: TalkSearchHit; full?: boolean }) {
  const { text, from, to } = hit.contextLine
  const { before, match, after } = hit.context
  if (!full) return <>{before}<mark>{match}</mark>{after}</>
  const start = from > 0 ? text.lastIndexOf('\n', from - 1) + 1 : 0
  const end = text.indexOf('\n', to)
  return <>{text.slice(start, from)}<mark>{match}</mark>{text.slice(to, end === -1 ? text.length : end)}</>
}

interface Props {
  talkPath: string
  talkTitle: string
  searchIndex: PreparedTalkSearch
  picked: TalkSearchHit | null
  thumbAt: (line: number) => { url?: string; number?: number }
  onSelect: (hit: TalkSearchHit) => void
  onReplace: (hits: readonly TalkSearchHit[], replacement: string) => Promise<void>
  replaceOpen: boolean
  onCommand: (id: SearchAction | 'replace-in-talk' | 'talk-search-close') => void
  onSearchAll: (query: string) => void
  registerAction: (action: ((id: SearchAction) => void) | null) => void
  host: HTMLDivElement | null
  inspector: HTMLElement | null
  options: TalkSearchOptions
  onOptions: (options: TalkSearchOptions) => void
  findDockShown: boolean
  position: Position | null
  setPosition: (position: Position | null) => void
  collapsed: boolean
  setCollapsed: (collapsed: boolean) => void
}

export default function TalkSearchPanel({
  talkPath, talkTitle, searchIndex, picked, thumbAt, onSelect, onReplace, replaceOpen,
  onCommand, onSearchAll, registerAction, host, inspector, findDockShown, options, onOptions, position, setPosition, collapsed, setCollapsed
}: Props) {
  const [query, setQuery] = useSlideQuery(talkPath, options.regex ? 'regex' : 'detail')
  const errorId = useId()
  const [filter, setFilter] = useState<Filter>('All')
  const [active, setActive] = useState(0)
  const [replacement, setReplacement] = useState('')
  const [busy, setBusy] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const drag = useRef<{ pointer: number; x: number; y: number; origin: Position; movedTo?: Position } | null>(null)
  const dragged = useRef(false)
  const [bounds, setBounds] = useState<{ top: number; home: number; right: number; bottom: number; inspectorWidth?: number }>()

  useLayoutEffect(() => {
    if (!host) return
    const modes = findDockShown ? inspector?.querySelector('.find-panel__modes') : null
    const update = (): void => {
      const rect = host.getBoundingClientRect()
      setBounds({
        top: rect.top, home: Math.max(rect.top + 40, (modes?.getBoundingClientRect().bottom ?? 0) + EDGE),
        right: rect.right, bottom: rect.bottom, inspectorWidth: inspector?.getBoundingClientRect().width
      })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(host)
    if (inspector) observer.observe(inspector)
    if (modes) observer.observe(modes)
    window.addEventListener('resize', update)
    return () => { observer.disconnect(); window.removeEventListener('resize', update) }
  }, [host, inspector, findDockShown])

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [])

  const constrain = ({ x, y }: Position): Position => ({
    x: Math.round(Math.min(Math.max(EDGE, x), Math.max(EDGE, (bounds?.right ?? innerWidth) - (panel.current?.offsetWidth ?? 0) - EDGE))),
    y: Math.round(Math.max((bounds?.top ?? 0) + EDGE, Math.min(y, (bounds?.bottom ?? innerHeight) - (collapsed ? 54 : 320))))
  })
  const placed = position && constrain(position)
  const top = placed?.y ?? bounds?.home ?? 40
  const style: CSSProperties = {
    top, left: placed?.x, right: placed ? undefined : EDGE,
    maxHeight: bounds ? bounds.bottom - top - EDGE : undefined,
    maxWidth: bounds?.inspectorWidth ? bounds.inspectorWidth - 2 * EDGE : undefined
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>): void {
    if (event.button !== 0 || !panel.current) return
    event.preventDefault()
    const rect = panel.current.getBoundingClientRect()
    dragged.current = false
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, origin: { x: rect.x, y: rect.y } }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: PointerEvent<HTMLButtonElement>): void {
    const start = drag.current
    if (!start || start.pointer !== event.pointerId) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (Math.abs(dx) + Math.abs(dy) < 4 && !start.movedTo) return
    start.movedTo = constrain({ x: start.origin.x + dx, y: start.origin.y + dy })
    dragged.current = true
    setPosition(start.movedTo)
  }

  function endDrag(): void {
    const movedTo = drag.current?.movedTo
    drag.current = null
    if (!movedTo) return
    try { localStorage.setItem(POSITION_KEY, JSON.stringify(movedTo)) } catch { /* position is still kept in this session */ }
  }

  function resetPosition(): void {
    setPosition(null)
    try { localStorage.removeItem(POSITION_KEY) } catch { /* position is still kept in this session */ }
  }

  const current = searchIndex.search(query, talkTitle, options)
  const hits = useMemo(() => filter === 'All' ? current.hits : current.hits.filter(hit => category(hit.kind) === filter), [current, filter])
  const counts = useMemo(() => {
    const values = { All: current.hits.length, Text: 0, Notes: 0, Pictures: 0, 'Tables and objects': 0 }
    for (const hit of current.hits) values[category(hit.kind)]++
    return values
  }, [current])
  const selected = Math.min(active, hits.length - 1)
  const selectedHit = hits[selected]
  const firstVisible = Math.max(0, Math.floor(selected / RESULT_LIMIT) * RESULT_LIMIT)
  const lastVisible = Math.min(firstVisible + RESULT_LIMIT, hits.length)
  const editableCount = hits.filter(hit => hit.edit).length
  const excluded = hits.length - editableCount
  const exclusions = new Set(hits.flatMap(hit => hit.edit ? [] : [hit.kind === 'picture-file' ? 'picture file names'
    : hit.kind === 'picture-ocr' ? 'text inside pictures' : hit.kind === 'embed' ? 'embedded pages' : 'protected text']))
  const groups = useMemo(() => {
    const result: { first: number; hits: TalkSearchHit[] }[] = []
    for (let i = firstVisible; i < lastVisible; i++) {
      const hit = hits[i]
      const last = result.at(-1)
      if (last?.hits[0].slide.line === hit.slide.line) last.hits.push(hit)
      else result.push({ first: i, hits: [hit] })
    }
    return result
  }, [hits, firstVisible, lastVisible])

  useLayoutEffect(() => { setActive(0) }, [query, filter, options])
  useLayoutEffect(() => {
    const index = picked ? hits.indexOf(picked) : -1
    if (index !== -1) setActive(index)
  }, [picked, hits])
  useEffect(() => {
    const container = list.current
    const row = container?.querySelector('[aria-current="true"]')
    if (!container || !row) return
    const viewport = container.getBoundingClientRect()
    const item = row.getBoundingClientRect()
    if (item.top < viewport.top) container.scrollTop += item.top - viewport.top
    else if (item.bottom > viewport.bottom) container.scrollTop += Math.min(item.top - viewport.top, item.bottom - viewport.bottom)
  }, [selected, hits, collapsed, replaceOpen, bounds?.bottom, top])

  const actionRef = useRef<(id: SearchAction) => void>(() => {})
  actionRef.current = id => {
    if (!selectedHit) return
    if (id === 'talk-search-go') { onSelect(selectedHit); return }
    const direction = id === 'talk-search-move-next' || id === 'search-next' ? 1 : -1
    const next = (selected + direction + hits.length) % hits.length
    setActive(next)
    if (id !== 'talk-search-move-next' && id !== 'talk-search-move-previous') onSelect(hits[next])
  }
  useEffect(() => {
    registerAction(id => actionRef.current(id))
    return () => registerAction(null)
  }, [registerAction])

  async function replace(targets: readonly TalkSearchHit[]): Promise<void> {
    if (busy) return
    setBusy(true)
    try { await onReplace(targets, replacement) }
    finally { setBusy(false) }
  }

  const keyTitle = (label: string, id: string): string => {
    const key = liveShortcutLabel(id)
    return key === 'no shortcut' ? label : `${label} (${key})`
  }

  return (
    <aside ref={panel} className="talk-search" aria-label="Find in this talk" data-talk-search
      data-collapsed={collapsed || undefined} style={style}
      onKeyDown={event => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return
        if (surfaceKey(event.nativeEvent, 'talk-search-close')) {
          event.preventDefault()
          event.stopPropagation()
          onCommand('talk-search-close')
          return
        }
        const action = FIND_ACTIONS.find(id => surfaceKey(event.nativeEvent, id))
        if (!action || !hits.length || (event.target !== input.current &&
          !(event.target instanceof Element && event.target.closest('.talk-search__results') && action.startsWith('talk-search-move')))) return
        event.preventDefault()
        event.stopPropagation()
        if (event.target !== input.current) input.current?.focus({ preventScroll: true })
        onCommand(action)
      }}>
      <div className="talk-search__head">
        <button type="button" className="talk-search__icon talk-search__drag" aria-label="Drag search panel"
          title="Drag to move. Activate to return to the right."
          onClick={event => { if (!dragged.current || event.detail === 0) resetPosition() }}
          onPointerDown={startDrag} onPointerMove={moveDrag}
          onLostPointerCapture={endDrag}><GripVertical size={16} aria-hidden /></button>
        <div className="talk-search__field">
          <Search size={15} aria-hidden />
          <input ref={input} type="search" value={query} aria-label="Search slides in this talk" placeholder="Find in this talk"
            aria-invalid={current.error ? true : undefined} aria-describedby={current.error ? errorId : undefined}
            spellCheck={false} onChange={event => setQuery(event.target.value)} />
          {current.active && !current.error && <output aria-live="polite" aria-atomic="true">{hits.length ? `${selected + 1} of ${hits.length}` : '0 matches'}</output>}
        </div>
        <button type="button" className="talk-search__icon" aria-label="Previous match" disabled={!hits.length}
          title={keyTitle('Previous match', 'app.search-previous')} onClick={() => onCommand('search-previous')}><ChevronUp size={16} aria-hidden /></button>
        <button type="button" className="talk-search__icon" aria-label="Next match" disabled={!hits.length}
          title={keyTitle('Next match', 'app.search-next')} onClick={() => onCommand('search-next')}><ChevronDown size={16} aria-hidden /></button>
        <button type="button" className="talk-search__icon" aria-label={collapsed ? 'Expand search' : 'Collapse search'} aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}>{collapsed ? <Maximize2 size={15} aria-hidden /> : <Minus size={16} aria-hidden />}</button>
        <button type="button" className="talk-search__icon" aria-label="Close search"
          title={keyTitle('Close search', 'talk-search-close')} onClick={() => onCommand('talk-search-close')}><X size={16} aria-hidden /></button>
      </div>
      {current.error && <p id={errorId} className="talk-search__message" role="status">{current.error}</p>}
      {!collapsed && <>
        {replaceOpen && <div className="talk-search__replace">
          <div className="talk-search__replace-row">
            <input aria-label="Replacement text" placeholder="Replace with" value={replacement}
              onChange={event => setReplacement(event.target.value)} />
            <button type="button" disabled={busy || !selectedHit?.edit} onClick={() => void replace([selectedHit])}>Replace match</button>
            <button type="button" className="talk-search__primary" disabled={busy || editableCount === 0}
              onClick={() => void replace(hits)}>Replace all {editableCount}</button>
          </div>
          {excluded > 0 && <p>{excluded} of {hits.length} stay as they are. Replace skips {Array.from(exclusions).join(', ')}.</p>}
        </div>}
        {current.hits.length > 0 && <div className="talk-search__filters" role="group" aria-label="Filter matches">
          {FILTERS.map(value => <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
            {value} <span>{counts[value]}</span>
          </button>)}
        </div>}
        {current.active && !current.error && !hits.length && <p className="talk-search__message" role="status">No matching text.</p>}
        {hits.length > RESULT_LIMIT && <p className="talk-search__message" role="status">
          Showing {firstVisible + 1}–{lastVisible} of {hits.length} matches. Refine your search to narrow the list.
        </p>}
        {hits.length > 0 && <ul className="talk-search__results" ref={list} aria-label="Matching slides">
          {groups.map(({ first, hits: matches }) => {
            const { slide } = matches[0]
            const thumb = thumbAt(slide.line)
            return (
              <li key={slide.line} className="talk-search__group">
                <div className="talk-search__thumb" aria-hidden="true">
                  {thumb.url ? <img src={thumb.url} alt="" loading="lazy" /> : <Picture size={19} />}
                </div>
                <div className="talk-search__matches">
                  <div className="talk-search__slide">{thumb.number != null && <span>{thumb.number}</span>}<strong>{slide.title}</strong></div>
                  {matches.map((hit, offset) => {
                    const position = first + offset
                    return <button key={position} type="button" aria-current={position === selected || undefined} data-read-only={!hit.edit || undefined}
                      onClick={() => { setActive(position); onSelect(hit); input.current?.focus({ preventScroll: true }) }}>
                      <small>{SEARCH_LOCATION[hit.kind]}{hit.row != null ? ' · row ' + hit.row : ''}</small>
                      <span><SearchMatchText hit={hit} full /></span>
                    </button>
                  })}
                </div>
              </li>
            )
          })}
        </ul>}
        <div className="talk-search__footer">
          <div className="talk-search__options" role="group" aria-label="Match options">
            <button type="button" aria-pressed={Boolean(options.matchCase)}
              onClick={() => onOptions({ ...options, matchCase: !options.matchCase })}>Match case</button>
            <button type="button" aria-pressed={Boolean(options.wholeWord)}
              onClick={() => onOptions({ ...options, wholeWord: !options.wholeWord })}>Whole word</button>
            <button type="button" aria-pressed={Boolean(options.regex)} title="Use a regular expression"
              onClick={() => onOptions({ ...options, regex: !options.regex })}>Regex</button>
          </div>
          <button type="button" aria-expanded={replaceOpen} onClick={() => onCommand('replace-in-talk')}>
            <ArrowLeftRight size={15} aria-hidden /> Replace
          </button>
          {query.trim() && !options.regex && <button type="button" className="talk-search__all-talks" onClick={() => onSearchAll(query)}>Search all talks</button>}
        </div>
      </>}
    </aside>
  )
}
