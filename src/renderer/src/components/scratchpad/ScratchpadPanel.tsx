// The Slide Scratchpad panel: candidates for the open talk (picked slides and agent visuals) to look at,
// sort and decide on. Floating over the workspace (header drags it, the corner resizes it), docked to the
// right, or collapsed to a pill. Keep and Reject only change an item's status. The two Insert buttons (ticket 2) are
// and card drags ask the workspace to change the outline (`insert`, ScratchpadInsert.tsx);
// no agent file is ever touched. Spec: docs/design/2026-10-27-slide-scratchpad/.
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { createPortal } from 'react-dom'
import { Ellipsis, GripVertical, PanelRightClose, Search } from 'lucide-react'
import {
  LISTS, LIST_LABEL, isFileProposal, scratchOrder, batchSections, groupCounts, listCounts, parseQuery, visibleItems,
  type BatchSection, type ScratchGroupFilter, type ScratchItem, type ScratchList
} from '../../../../shared/scratchpad'
import { useSlideSelection } from '../../lib/useSlideSelection'
import type { ScratchpadData } from '../../lib/useScratchpad'
import type { ScratchpadLayoutApi } from '../../lib/useScratchpadLayout'
import { notify } from '../../lib/notify'
import { ScratchpadCard } from './ScratchpadCard'
import { ScratchSlidePictures } from './ScratchSlidePicture'
import { ScratchpadEmpty } from './ScratchpadEmpty'
import { ScratchpadGroupMenu, type GroupMenuRow } from './ScratchpadGroupMenu'
import { ScratchpadPreview } from './ScratchpadPreview'
import { ScratchpadCompare } from './ScratchpadCompare'
import { ScratchpadInsertButtons, ScratchpadPlaceNote, type ScratchpadInsertApi } from './ScratchpadInsert'
import { scratchVisuals, placeRows } from '../../../../shared/scratchpad-insert'
import '../../scratchpad.css'

/** What the command registry's Slide Scratchpad commands run (WorkspaceLayout's handler map calls these). */
export interface ScratchpadActions {
  'scratchpad-move-up'?: () => void
  'scratchpad-move-down'?: () => void
  'scratchpad-keep'?: () => void
  'scratchpad-reject'?: () => void
  'scratchpad-move-back'?: () => void
  'scratchpad-move-to-group'?: () => void
  'scratchpad-new-group'?: () => void
  'scratchpad-remove-missing'?: () => void
  'scratchpad-insert-slide'?: () => void
  'scratchpad-insert-visual'?: () => void
  'scratchpad-compare'?: () => void
  'scratchpad-change-place'?: () => void
}

/** Compare side by side takes this many ticked items. */
export const COMPARE_MIN = 2
export const COMPARE_MAX = 4

const CHIP_LABEL: Partial<Record<ScratchList, string>> = { proposed: 'Proposed', slides: 'Picked', visuals: 'Visuals' }
const plural = (n: number): string => (n === 1 ? '1 item' : `${n} items`)

export default function ScratchpadPanel({ data, layoutApi, registerActions, onOpenSlideBrowser, insert, outlineText = '', renderSlidePicture, showProposal, pillHost, dockHost, onExpand, onDock, onOpenSketch, currentSlide, onCopyItem }: {
  dockHost?: HTMLElement | null
  onExpand?: () => void
  onDock?: () => void
  currentSlide?: { title: string; markdown: string }
  onCopyItem?: (item: ScratchItem) => void
  onOpenSketch?: (name?: string, breakdown?: boolean) => void
  outlineText?: string
  renderSlidePicture?: (markdown: string) => Promise<string | null>
  showProposal?: boolean
  /** Where the collapsed pill sits (R17): a slot in the status bar, so it never floats over the strip or the controls. Without a host it is drawn in place. */
  pillHost?: HTMLElement | null
  data: ScratchpadData
  layoutApi: ScratchpadLayoutApi
  registerActions: (actions: ScratchpadActions) => void
  onOpenSlideBrowser: () => void
  /** Inserting (ticket 2): what the workspace offers; without it the panel shows no Insert buttons. */
  insert?: ScratchpadInsertApi
}): JSX.Element {
  const { layout } = layoutApi
  const docked = layout.mode === 'docked'
  const [dockTools, setDockTools] = useState(false)
  const { items, groups } = data.snapshot
  const [query, setQuery] = useState('')
  const [list, setList] = useState<ScratchList>(showProposal ? 'proposed' : 'all')
  const [group, setGroup] = useState<ScratchGroupFilter>('all')
  const inTalkIds = new Set([...outlineText.matchAll(/\{id=([A-Za-z0-9_-]+)\}/g)].map(match => match[1]))
  const inTalk = (item: ScratchItem): boolean => Boolean(item.slide?.slideId && inTalkIds.has(item.slide.slideId))
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [menu, setMenu] = useState<'filter' | 'move' | 'new' | null>(null)
  /** Compare side by side: the items in the columns, in the order they were ticked; null shows the list. */
  const [compareCurrent, setCompareCurrent] = useState(false)
  const [compareIds, setCompareIds] = useState<string[] | null>(null)
  /** Change place is open (from the note's link or the command). */
  const [placeOpen, setPlaceOpen] = useState(false)

  // A choice that points at an item or group that is gone is dropped.
  useEffect(() => {
    const ids = new Set(items.map((i) => i.id))
    setPreviewId((p) => (p && !ids.has(p) ? null : p))
    setCompareIds((c) => (c && c.some((id) => !ids.has(id)) ? (c.filter((id) => ids.has(id)).length > 0 ? c.filter((id) => ids.has(id)) : null) : c))
  }, [items])
  useEffect(() => {
    if (group !== 'all' && group !== 'ungrouped' && !groups.some((g) => g.id === group)) setGroup('all')
  }, [groups, group])

  const counts = useMemo(() => listCounts(items), [items])
  const gCounts = useMemo(() => groupCounts(items, groups), [items, groups])
  const parsed = useMemo(() => parseQuery(query), [query])
  const manual = data.snapshot.sort === 'manual'
  const visible = useMemo(() => {
    const result = visibleItems(items, { list, group, query })
    if (!manual) return result
    const order = scratchOrder(items, data.snapshot.order)
    const rank = new Map(order.map((id, index) => [id, index]))
    return result.sort((a,b) => rank.get(a.id)! - rank.get(b.id)!)
  }, [items, list, group, query, manual, data.snapshot.order])
  const showArrivalGroups = !docked && !manual && list !== 'kept' && list !== 'rejected'
  const sections = useMemo(() => {
    const proposals = new Map<string, BatchSection & { proposalFile?: string }>()
    const ordinary: ScratchItem[] = []
    for (const item of visible) {
      const file = isFileProposal(item) ? item.slide.sketchFile : undefined
      if (!file) { ordinary.push(item); continue }
      let section = proposals.get(file)
      if (!section) {
        section = { key: file, label: item.sourceSketchTitle ?? file, day: '', items: [], proposalFile: file }
        proposals.set(file, section)
      }
      section.items.push(item)
    }
    const rest: (BatchSection & { proposalFile?: string })[] = showArrivalGroups
      ? batchSections(ordinary)
      : [{ key: 'flat', day: '', label: '', items: ordinary }]
    return [...proposals.values(), ...rest.filter(section => section.items.length)]
  }, [showArrivalGroups, visible])
  const displayed = useMemo(() => sections.flatMap(section => section.items), [sections])
  const selection = useSlideSelection(displayed.map(item => item.id))
  const selectedIds = selection.pickedIndices.map(index => displayed[index].id)
  const batchIds = displayed.filter(item => selectedIds.includes(item.id)).map(item => item.id)
  const batchSlideCount = batchIds.reduce((count, id) => { const item = items.find(candidate => candidate.id === id); return count + (item?.slide ? placeRows(item.slide?.markdown ?? '').filter(row => row.level >= 2).length : 1) }, 0)
  const focusedId = selection.focusedIndex == null ? null : displayed[selection.focusedIndex].id
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const groupOf = (id: string | null) => groups.find((g) => g.id === id) ?? null
  const groupName = group === 'ungrouped' ? 'Ungrouped' : groups.find((g) => g.id === group)?.name ?? ''

  const targetIds = useCallback((): string[] => (selectedIds.length > 0 ? selectedIds : focusedId ? [focusedId] : []), [selectedIds, focusedId])
  const orderDrag = useRef<string[] | null>(null)
  const [orderTarget, setOrderTarget] = useState<{ id: string; edge: 'before' | 'after' } | null>(null)
  const orderEdge = (event: DragEvent<HTMLDivElement>): 'before' | 'after' => {
    const box = event.currentTarget.getBoundingClientRect()
    return event.clientY > box.top + box.height / 2 ? 'after' : 'before'
  }
  const endOrderDrag = (): void => {
    orderDrag.current = null
    setOrderTarget(null)
  }
  // The move follows the cards on screen, while the store checks its ungrouped sort order.
  const orderSource = (id: string): string | undefined => {
    const item = byId.get(id)
    return isFileProposal(item) ? item.slide.sketchFile : undefined
  }
  const saveOrder = (ids: string[], next: string[]): void => {
    const moved = new Set(next.filter((id, index) => id !== ids[index]).map(orderSource))
    if (moved.size) void data.reorder(visible.filter(item => moved.has(orderSource(item.id))).map(item => item.id),
      next.filter(id => moved.has(orderSource(id))))
  }
  const arrange = (picked: string[], target: string, after = false): void => {
    if (insert?.busy || picked.includes(target) || picked.some(id => orderSource(id) !== orderSource(target))) return
    const ids = displayed.map(item => item.id)
    const moving = ids.filter(id => picked.includes(id))
    const next = ids.filter(id => !picked.includes(id))
    const at = next.indexOf(target)
    if (!moving.length || at < 0) return
    next.splice(at + (after ? 1 : 0), 0, ...moving)
    saveOrder(ids, next)
  }
  const moveSelected = (down: boolean): void => {
    if (insert?.busy) return
    const picked = new Set(targetIds())
    const ids = displayed.map(item => item.id)
    const next = [...ids]
    // Visit from the moving edge: each selected run swaps with one unselected neighbour.
    // A run already at the boundary stays put; other runs may still move.
    for (let i = down ? next.length - 2 : 1; down ? i >= 0 : i < next.length; i += down ? -1 : 1) {
      const neighbour = i + (down ? 1 : -1)
      if (picked.has(next[i]) && !picked.has(next[neighbour]) && orderSource(next[i]) === orderSource(next[neighbour])) {
        ;[next[i], next[neighbour]] = [next[neighbour], next[i]]
      }
    }
    saveOrder(ids, next)
  }
  const clearSelection = (): void => { selection.clear(); setMenu(null) }

  const keep = useCallback(async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return
    if (await data.setStatus(ids, 'kept')) { notify(ids.length === 1 ? 'Kept for the library' : `${ids.length} items kept for the library`, 'info', 'scratchpad'); clearSelection(); setPreviewId(null) }
  }, [data])
  const reject = useCallback(async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return
    const one = ids.length === 1
    if (await data.setStatus(ids, 'rejected')) { notify(one ? 'Rejected. You can move it back from Rejected.' : `${ids.length} items rejected. You can move them back from Rejected.`, 'info', 'scratchpad'); clearSelection(); setPreviewId(null) }
  }, [data])
  const moveBack = useCallback(async (ids: string[]): Promise<void> => {
    if (ids.length === 0) return
    if (await data.setStatus(ids, 'active')) { notify('Moved back to the Slide Scratchpad', 'info', 'scratchpad'); clearSelection(); setPreviewId(null) }
  }, [data])
  const moveToGroup = useCallback(async (ids: string[], target: string | null): Promise<void> => {
    if (ids.length === 0) return
    if (await data.setGroup(ids, target)) {
      const name = target ? groups.find((g) => g.id === target)?.name ?? 'the group' : 'Ungrouped'
      notify(`Moved ${plural(ids.length)} to ${name}`, 'info', 'scratchpad'); clearSelection()
    }
  }, [data, groups])
  const removeMissing = useCallback(async (ids: string[]): Promise<void> => {
    const gone = ids.filter((id) => byId.get(id)?.missing)
    if (gone.length === 0) { notify('Choose an item whose file is missing.', 'info', 'scratchpad'); return }
    if (await data.removeMissing(gone)) clearSelection()
  }, [data, byId])

  // The registry's commands act on the current selection and say so when there is none.
  const needSelection = (run: (ids: string[]) => void, what: string) => (): void => {
    const ids = targetIds()
    if (ids.length === 0) notify(`Select Slide Scratchpad items to ${what} first.`, 'info', 'scratchpad')
    else run(ids)
  }
  // The insert commands act on the one item selected (or shown in the big preview).
  const insertOne = (mode: 'slide' | 'visual'): void => {
    const ids = previewId ? [previewId] : targetIds()
    if (mode === 'slide' && ids.length > 1 && insert) { void insert.insertMany(displayed.filter(item => ids.includes(item.id)).map(item => item.id)).then(ok => { if (ok) clearSelection() }); return }
    const item = ids.length === 1 ? byId.get(ids[0]) : undefined
    if (!insert) return
    if (!item) { notify('Select one Slide Scratchpad item to insert first.', 'info', 'scratchpad'); return }
    if (item.fileKind === 'sketch') return
    if (mode === 'slide' && item.kind === 'file') { notify('Choose a picked or proposed slide to insert whole.', 'info', 'scratchpad'); return }
    if (mode === 'visual' && item.kind !== 'file') {
      const visuals = scratchVisuals(item.slide?.markdown ?? '')
      if (visuals.length > 1) { notify(`This slide shows ${visuals.length} visuals: choose one with Insert visual only in the Slide Scratchpad.`, 'info', 'scratchpad'); selection.reset(displayed.findIndex(i => i.id === item.id)); return }
      void insert.insert(item, 'visual', visuals[0] ?? null)
      return
    }
    void insert.insert(item, mode)
  }
  const compareTicked = (): void => {
    const ids = selectedIds
    if (ids.length < COMPARE_MIN || ids.length > COMPARE_MAX) { notify('Tick 2 to 4 Slide Scratchpad items to compare them side by side.', 'info', 'scratchpad'); return }
    setPreviewId(null); setMenu(null); setCompareCurrent(false); setCompareIds(ids)
  }
  const actionsRef = useRef<ScratchpadActions>({})
  actionsRef.current = {
    'scratchpad-move-up': () => moveSelected(false),
    'scratchpad-move-down': () => moveSelected(true),
    'scratchpad-keep': needSelection((ids) => void keep(ids), 'keep'),
    'scratchpad-reject': needSelection((ids) => void reject(ids), 'reject'),
    'scratchpad-move-back': needSelection((ids) => void moveBack(ids), 'move back'),
    'scratchpad-move-to-group': needSelection(() => setMenu('move'), 'move'),
    'scratchpad-new-group': () => setMenu('new'),
    'scratchpad-remove-missing': needSelection((ids) => void removeMissing(ids), 'clean up'),
    'scratchpad-insert-slide': () => insertOne('slide'),
    'scratchpad-insert-visual': () => insertOne('visual'),
    'scratchpad-compare': () => compareTicked(),
    'scratchpad-change-place': () => { if (insert) { setPreviewId(null); setPlaceOpen(true) } }
  }
  useEffect(() => {
    registerActions({
      'scratchpad-move-up': () => actionsRef.current['scratchpad-move-up']?.(),
      'scratchpad-move-down': () => actionsRef.current['scratchpad-move-down']?.(),
      'scratchpad-keep': () => actionsRef.current['scratchpad-keep']?.(),
      'scratchpad-reject': () => actionsRef.current['scratchpad-reject']?.(),
      'scratchpad-move-back': () => actionsRef.current['scratchpad-move-back']?.(),
      'scratchpad-move-to-group': () => actionsRef.current['scratchpad-move-to-group']?.(),
      'scratchpad-new-group': () => actionsRef.current['scratchpad-new-group']?.(),
      'scratchpad-remove-missing': () => actionsRef.current['scratchpad-remove-missing']?.(),
      'scratchpad-insert-slide': () => actionsRef.current['scratchpad-insert-slide']?.(),
      'scratchpad-insert-visual': () => actionsRef.current['scratchpad-insert-visual']?.(),
      'scratchpad-compare': () => actionsRef.current['scratchpad-compare']?.(),
      'scratchpad-change-place': () => actionsRef.current['scratchpad-change-place']?.()
    })
  }, [registerActions])

  const toggleTick = (id: string): void => {
    selection.toggle(displayed.findIndex(item => item.id === id))
  }
  const showFolder = (): void => { void window.tw.scratchpad.revealFolder().then((r) => { if (!r.ok) notify(r.error, 'warning', 'scratchpad') }) }

  const createGroupThen = async (name: string, then: (id: string) => void): Promise<boolean> => {
    const created = await data.createGroup(name)
    if (!created) return false
    then(created.id)
    return true
  }
  const filterRows: GroupMenuRow[] = [
    { id: 'all', label: 'All items', count: gCounts.all, current: group === 'all' },
    { id: 'ungrouped', label: 'Ungrouped', count: gCounts.ungrouped, current: group === 'ungrouped' },
    ...groups.map((g) => ({ id: g.id, label: g.name, count: gCounts.byId[g.id] ?? 0, current: group === g.id }))
  ]
  const moveRows: GroupMenuRow[] = [{ id: '', label: 'Ungrouped' }, ...groups.map((g) => ({ id: g.id, label: g.name }))]

  // ── Pointer drag (header) and resize (corner) of the floating box ──────────────────────────────
  const drag = (e: React.PointerEvent, mode: 'move' | 'size'): void => {
    if (layout.mode !== 'float' || e.button !== 0) return
    if (mode === 'move' && (e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    const target = e.currentTarget as HTMLElement
    target.setPointerCapture(e.pointerId)
    const start = { x: e.clientX, y: e.clientY, box: layout.box }
    const next = (m: PointerEvent) => (mode === 'move'
      ? { ...start.box, x: start.box.x + m.clientX - start.x, y: start.box.y + m.clientY - start.y }
      : { ...start.box, w: start.box.w + m.clientX - start.x, h: start.box.h + m.clientY - start.y })
    const move = (m: PointerEvent): void => layoutApi.setBox(next(m), false)
    const up = (m: PointerEvent): void => {
      target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up)
      layoutApi.setBox(next(m), true)
    }
    target.addEventListener('pointermove', move); target.addEventListener('pointerup', up); target.addEventListener('pointercancel', up)
  }

  if (layout.mode === 'collapsed') {
    const pill = (
      <button type="button" className={`sp-pill${pillHost ? ' sp-pill--status' : ''}`} onClick={onExpand ?? layoutApi.expand} title="Show the Slide Scratchpad" aria-label={`Slide Scratchpad, ${data.activeCount}. Expand`}>
        Slide Scratchpad · {data.activeCount} <span>Expand</span>
      </button>
    )
    return pillHost ? createPortal(pill, pillHost) : pill
  }

  const style = docked ? undefined : { left: layout.box.x, top: layout.box.y, width: layout.box.w, height: layout.box.h }
  const empty = items.length === 0 && !data.loading
  const previewItem = previewId ? byId.get(previewId) ?? null : null
  const selectedOne = !previewItem && selectedIds.length < 2 ? byId.get(selectedIds[0] ?? focusedId ?? '') ?? null : null
  const listIsTriage = list !== 'kept' && list !== 'rejected'
  const startCurrentComparison = (item: ScratchItem): void => {
    setPreviewId(null)
    setCompareCurrent(true)
    setCompareIds([item.id])
  }
  const copyItem = (item: ScratchItem) => !item.missing && onCopyItem && <button type="button" className="sp-btn sp-btn--sm" onClick={() => onCopyItem(item)}>Copy for agent</button>
  const openProposed = (): void => {
    setPreviewId(null)
    setList('proposed')
    setGroup('all')
    setQuery('')
    clearSelection()
  }
  const addProposed = (ids: string[]) => void insert?.insertMany(ids).then(ok => { if (ok) clearSelection() })
  const itemActions = (ids: string[], item?: ScratchItem, withMove = true): JSX.Element => (
    item && item.status !== 'active'
      ? <>{copyItem(item)}<button type="button" className="sp-btn sp-btn--sm" onClick={() => void moveBack(ids)}>Move back</button></>
      : (
        <>
          {item?.fileKind === 'sketch' && !item.missing && <button type="button" className="sp-btn sp-btn--sm sp-btn--primary" onClick={() => onOpenSketch?.(item.file)}>Open sketch</button>}
          {item?.fileKind === 'sketch' && !item.missing && <button type="button" className="sp-btn sp-btn--sm" onClick={() => item.hasFileProposals ? openProposed() : onOpenSketch?.(item.file, true)}>{item.hasFileProposals ? 'View proposed slides' : 'Break into slides'}</button>}
          {insert && isFileProposal(item) && <button type="button" className="sp-btn sp-btn--sm sp-btn--primary" disabled={insert.busy} onClick={() => addProposed(ids)}>Add to the talk</button>}
          {insert && item && !isFileProposal(item) && item.fileKind !== 'sketch' && ids.length === 1 && <ScratchpadInsertButtons api={insert} item={item} />}
          {item && currentSlide && !compareIds && item.fileKind !== 'sketch' && <button type="button" className="sp-btn sp-btn--sm" onClick={() => startCurrentComparison(item)}>Compare with this slide</button>}
          {item && copyItem(item)}
          <button type="button" className="sp-btn sp-btn--sm" onClick={() => void keep(ids)}>Keep for library</button>
          <button type="button" className="sp-btn sp-btn--sm" onClick={() => void reject(ids)}>Reject</button>
          {withMove && <span className="sp-anchor">
            <button type="button" className="sp-btn sp-btn--sm" aria-haspopup="menu" aria-expanded={menu === 'move'} onClick={() => setMenu(menu === 'move' ? null : 'move')}>Move to group… ▾</button>
            {menu === 'move' && (
              <ScratchpadGroupMenu
                heading={`Move ${plural(ids.length)} to`} rows={moveRows}
                onPick={(id) => void moveToGroup(ids, id === '' ? null : id)}
                onNewGroup={(name) => createGroupThen(name, (id) => void moveToGroup(ids, id))}
                onClose={() => setMenu(null)}
              />
            )}
          </span>}
        </>
      )
  )
  const placeNote = (item: ScratchItem | null, batch = false, proposal = isFileProposal(item)): JSX.Element | null => (
    insert && item?.fileKind !== 'sketch'
      ? <ScratchpadPlaceNote api={insert} item={item} batch={batch} proposal={proposal} open={placeOpen} onOpenChange={setPlaceOpen} />
      : null
  )
  const compareItems = compareIds ? compareIds.map((id) => byId.get(id)).filter((i): i is ScratchItem => Boolean(i)) : null
  const insertedNote = (item: ScratchItem): string | null => {
    if (!item.insertedAt) return null
    // By title, not number: a number goes stale with the next edit above it. Gone from the talk (an Undo, a delete):
    // said so, and the item can be inserted again as before.
    if (!item.insertedInto) return 'Inserted'
    return insert && !insert.hasSlideTitled(item.insertedInto) ? 'Inserted before · not in the talk now' : `Inserted · ‘${item.insertedInto}’`
  }

  const orderControls = <div className="sp-order-controls">
    <label>Order <select aria-label="Slide Scratchpad sort order" value={manual ? 'manual' : 'newest'} disabled={insert?.busy} onChange={event => void data.setSort(event.target.value as 'manual' | 'newest')}><option value="newest">Newest first</option><option value="manual">Your order</option></select></label>
    <button type="button" className="sp-btn sp-btn--sm" aria-label="Move selected items up" disabled={insert?.busy || targetIds().length === 0} onClick={() => moveSelected(false)}>Move up</button>
    <button type="button" className="sp-btn sp-btn--sm" aria-label="Move selected items down" disabled={insert?.busy || targetIds().length === 0} onClick={() => moveSelected(true)}>Move down</button>
  </div>
  const groupFilter = <span className="sp-anchor">
    <button type="button" className="sp-btn" aria-haspopup="menu" aria-expanded={menu === 'filter' || menu === 'new'} onClick={() => setMenu(menu === 'filter' ? null : 'filter')}>
      {group === 'all' ? 'All items' : groupName} ▾
    </button>
    {(menu === 'filter' || menu === 'new') && <ScratchpadGroupMenu
      startNaming={menu === 'new'}
      heading="Show group" rows={filterRows}
      onPick={(id) => { setGroup(id); if (!listIsTriage) setList('all') }}
      onNewGroup={(name) => createGroupThen(name, (id) => { setGroup(id); if (!listIsTriage) setList('all') })}
      onClose={() => setMenu(null)}
    />}
  </span>
  const dockControls = <div className="sp-dock-controls">
    <button type="button" className="sp-dock-button" onClick={() => { setDockTools(false); layoutApi.float() }}><PanelRightClose size={14} aria-hidden="true" />Float</button>
    <div className="sp-anchor">
      <button type="button" className="sp-dock-button" aria-label="Scratchpad options" aria-expanded={dockTools} onClick={() => { setMenu(null); setDockTools(!dockTools) }}>
        <Ellipsis size={16} aria-hidden="true" />
      </button>
      {dockTools && <div className="sp-menu sp-dock-menu" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); setDockTools(false); setMenu(null) } }}>
        {onOpenSketch && <button type="button" className="sp-btn sp-btn--sm" onClick={() => { setDockTools(false); onOpenSketch() }}>New sketch</button>}
        <button type="button" className="sp-btn sp-btn--sm" onClick={() => { setDockTools(false); layoutApi.collapse() }}>Collapse</button>
        {groupFilter}
        {orderControls}
      </div>}
    </div>
  </div>

  const panel = (
    <section
      className={`sp-panel sp-panel--${docked ? 'docked' : 'float'}${empty ? ' is-empty' : ''}`}
      style={style}
      aria-label="Slide Scratchpad"
    >
      {!docked && <div className="sp-head" onPointerDown={(e) => drag(e, 'move')}>
        <GripVertical size={14} className="sp-grip" aria-hidden="true" />
        <b>Slide Scratchpad</b><span className="sp-count">{data.activeCount}</span>
        <span className="sp-flex" />
        {onOpenSketch && <button type="button" className="sp-btn sp-btn--sm" onClick={() => onOpenSketch()}>New sketch</button>}
        {layoutApi.canDock && <button type="button" className="sp-btn sp-btn--sm" onClick={onDock ?? layoutApi.dock}>Dock to the right</button>}
        <button type="button" className="sp-btn sp-btn--sm" onClick={layoutApi.collapse}>Collapse</button>
      </div>}
      {docked && (empty || previewItem || compareItems?.length) ? <div className="sp-dock-head">{dockControls}</div> : null}

      {empty ? (
        <ScratchpadEmpty onShowFolder={showFolder} onOpenSlideBrowser={onOpenSlideBrowser} onNewSketch={onOpenSketch ? () => onOpenSketch() : undefined} />
      ) : previewItem ? (
        <ScratchpadPreview
          item={previewItem} inTalk={inTalk(previewItem)}
          group={groupOf(previewItem.group)}
          onBack={() => setPreviewId(null)}
          actions={itemActions([previewItem.id], previewItem)}
          note={previewItem.status === 'active' ? placeNote(previewItem) : null}
        />
      ) : compareItems && compareItems.length > 0 ? (
        <ScratchpadCompare
          items={compareItems} inTalk={inTalk}
          groupOf={groupOf}
          current={compareCurrent ? currentSlide : undefined}
          onBack={() => { setCompareCurrent(false); setCompareIds(null) }}
          onTakeOut={(id) => setCompareIds((c) => { const next = (c ?? []).filter((x) => x !== id); return next.length > 0 ? next : null })}
          onOpen={(id) => setPreviewId(id)}
          actions={(item) => itemActions([item.id], item, false)}
          note={placeNote(null, false, compareItems.some(isFileProposal))}
        />
      ) : (
        <>
          <div className="sp-top">
            {!docked && orderControls}
            <div className="sp-searchrow">
              <label className="sp-search">
                <Search size={14} aria-hidden="true" />
                <input
                  value={query} spellCheck={false} aria-label="Search the Slide Scratchpad"
                  placeholder="Search the Scratchpad"
                  title="Type a kind before your words: slide: svg: html: pic: — or from: and a talk name for one talk"
                  onChange={(e) => setQuery(e.target.value)}
                />
                {query && <button type="button" className="sp-link" onClick={() => setQuery('')}>Clear</button>}
              </label>
              {docked ? dockControls : groupFilter}
            </div>
            <div className="sp-tabs" role="tablist" aria-label="Scratchpad items">
            {LISTS.map((l) => (
              <button key={l} type="button" role="tab" aria-selected={list === l} aria-label={`${LIST_LABEL[l]} ${counts[l]}`}
                className={list === l ? 'is-on' : ''} onClick={() => { setList(l); clearSelection() }}>
                {CHIP_LABEL[l] ?? LIST_LABEL[l]}<em>{counts[l]}</em>
              </button>
            ))}
            </div>
          </div>

          <div className="sp-main">
            {query ? (
              <div className="sp-res"><b>{visible.length}</b> match &ldquo;{query}&rdquo;{group !== 'all' && listIsTriage ? <> in <b>{groupName}</b></> : null} · {manual ? 'your order' : 'newest first'}</div>
            ) : list === 'kept' ? (
              <div className="sp-note">Kept items are marked for your library, which all your talks will share. Move one back to use it in this talk.</div>
            ) : list === 'rejected' ? (
              <div className="sp-note">Rejected items are never deleted. Move one back to bring it into the Slide Scratchpad again.</div>
            ) : docked && group === 'all' ? null : group === 'all' ? (
              <div className="sp-res"><b>{visible.length}</b> {visible.length === 1 ? 'item' : 'items'}, {manual ? 'your order' : 'newest first'}</div>
            ) : (
              <div className="sp-res"><b>{groupName}</b> · {plural(visible.length)}, {manual ? 'your order' : 'newest first'}</div>
            )}
            {visible.length === 0 ? (
              <div className="sp-none">
                {query || group !== 'all' ? <>Nothing matches. {query && <button type="button" className="sp-link" onClick={() => setQuery('')}>Clear the search</button>}{query && group !== 'all' ? ' or ' : ''}{group !== 'all' && <button type="button" className="sp-link" onClick={() => setGroup('all')}>show All items</button>}.</> : 'Nothing here.'}
              </div>
            ) : (
              <div className="sp-grid">
                {sections.map((section, index, all) => (
                  <div className="sp-section" key={section.key}>
                    {section.day && section.day !== all[index - 1]?.day && <div className="sp-day">{section.day}</div>}
                    {section.proposalFile ? <div className="sp-proposal-header">
                      <b>{section.label}</b>
                      {insert && listIsTriage && <button type="button" className="sp-btn sp-btn--sm" disabled={insert.busy}
                        aria-label={`Add all slides from ${section.label}`}
                        onClick={() => addProposed(section.items.map(item => item.id))}>Add all {section.items.length}</button>}
                    </div> : section.label && <div className="sp-batch">{section.label}<em>{section.items.length}</em></div>}
                    <div className="sp-cards">
                      {section.items.map((item) => (
                        <div key={item.id} className={`sp-order-card${!docked || manual ? ' has-order-handle' : ''}`}
                          data-order-target={orderTarget?.id === item.id ? orderTarget.edge : undefined}
                          onDragOver={event => {
                            const moving = orderDrag.current
                            if (!moving) return
                            event.stopPropagation()
                            if (moving.includes(item.id) || insert?.busy || moving.some(id => orderSource(id) !== orderSource(item.id))) {
                              event.dataTransfer.dropEffect = 'none'
                              setOrderTarget(null)
                              return
                            }
                            event.preventDefault()
                            event.dataTransfer.dropEffect = 'move'
                            const edge = orderEdge(event)
                            setOrderTarget(current => current?.id === item.id && current.edge === edge ? current : { id: item.id, edge })
                          }}
                          onDragLeave={event => {
                            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
                            setOrderTarget(current => current?.id === item.id ? null : current)
                          }}
                          onDrop={event => {
                            const moving = orderDrag.current
                            if (!moving) return
                            event.preventDefault()
                            event.stopPropagation()
                            endOrderDrag()
                            arrange(moving, item.id, orderEdge(event) === 'after')
                          }}>
                        {(!docked || manual) && <button type="button" className="sp-order-handle" aria-label={`Arrange ${item.title}`} title="Drag to arrange in Your order" draggable={!insert?.busy}
                          onDragStart={event => { event.stopPropagation(); orderDrag.current = selectedIds.includes(item.id) ? batchIds : [item.id]; event.dataTransfer.setData('application/x-talkweaver-scratchpad-order', item.id); event.dataTransfer.effectAllowed = 'move' }}
                          onDragEnd={endOrderDrag}><GripVertical size={14} aria-hidden="true" /></button>}
                        <ScratchpadCard item={item} terms={parsed.terms}
                          ticked={selectedIds.includes(item.id)} selected={focusedId === item.id && selectedIds.length === 0}
                          groupTag={group === 'all' ? groupOf(item.group) : null}
                          onSelect={(event) => { const index = displayed.findIndex(i => i.id === item.id); if (event?.shiftKey) selection.extendTo(index, selection.focusedIndex ?? index); else if (event?.metaKey || event?.ctrlKey) selection.toggle(index); else selection.reset(index); setMenu(null) }}
                          onTick={() => toggleTick(item.id)}
                          onOpen={() => setPreviewId(item.id)}
                          onMoveBack={() => void moveBack([item.id])}
                          onRemoveMissing={() => void removeMissing([item.id])}
                          onAdd={insert && isFileProposal(item) ? () => addProposed([item.id]) : undefined}
                          adding={insert?.busy}
                          insertedNote={insertedNote(item)}
                          inTalk={inTalk(item)}
                        />
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {listIsTriage && (
            <div className="sp-foot">
              {selectedIds.length >= 2 ? (
                <>
                  <div className="sp-batchbar">
                    <b>{selectedIds.length} selected</b>
                    {insert && <button type="button" className="sp-btn sp-btn--sm sp-btn--primary" disabled={insert.busy || selectedIds.some(id => byId.get(id)?.missing || byId.get(id)?.fileKind === 'sketch')} onClick={() => void insert.insertMany(batchIds).then(ok => { if (ok) clearSelection() })}>{selectedIds.every(id => isFileProposal(byId.get(id))) ? `Add ${selectedIds.length} to the talk` : selectedIds.every(id => Boolean(byId.get(id)?.slide)) ? `Insert ${batchSlideCount} slides` : 'Insert selection as slides'}</button>}
                    {itemActions(selectedIds)}
                    <button type="button" className="sp-btn sp-btn--sm sp-btn--primary" disabled={selectedIds.length > COMPARE_MAX} onClick={compareTicked}>Compare side by side</button>
                    <span className="sp-flex" />
                    <button type="button" className="sp-link" onClick={clearSelection}>Clear selection</button>
                  </div>
                  {placeNote(null, true, selectedIds.some(id => isFileProposal(byId.get(id))))}
                  {selectedIds.length > COMPARE_MAX && <div className="sp-why">Compare side by side takes 2 to 4 items. Untick some to compare.</div>}
                </>
              ) : selectedOne ? (
                <div className="sp-single">
                  <div className="sp-who">Selected: {selectedOne.title}<span className="sp-flex" /><button type="button" className="sp-link" onClick={() => setPreviewId(selectedOne.id)}>Open big preview</button></div>
                  <div className="sp-actions">{itemActions([selectedOne.id], selectedOne)}</div>
                  {selectedOne.status === 'active' && placeNote(selectedOne)}
                </div>
              ) : (
                <>
                  {placeNote(null, false, list === 'proposed' && visible.some(isFileProposal))}
                </>
              )}
            </div>
          )}
        </>
      )}
      {!docked && <div className="sp-resize" onPointerDown={(e) => drag(e, 'size')} aria-hidden="true" />}
    </section>
  )
  const content = <ScratchSlidePictures.Provider value={renderSlidePicture ?? null}>{panel}</ScratchSlidePictures.Provider>
  return docked ? (dockHost ? createPortal(content, dockHost) : <></>) : content
}
