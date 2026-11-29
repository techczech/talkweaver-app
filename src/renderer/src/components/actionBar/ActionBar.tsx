import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Icon, type IconName } from '../ToolbarMenu'
import type { ToolbarIconToken } from '../../../../shared/command-registry'
import { planButtonOverflow } from './overflow'
import type { ActionBarSection, ResolvedActionBarItem } from './model'

/** `lead`: the compact control that opens the editor's toolbar (the Plain / Markdown switch, R1), kept before the buttons whatever their count. */
export type ActionBarProps = { sections: ActionBarSection[]; lead?: ReactNode; tail?: ReactNode }
type TokenIsIconName = ToolbarIconToken extends IconName ? true : false
const tokenVocabularyIsCovered: TokenIsIconName = true
void tokenVocabularyIsCovered
const iconFor = (token: ToolbarIconToken): IconName => token

type BarItem = { item: ResolvedActionBarItem; section: number }

function actionsExceedFit(fit: HTMLDivElement): boolean {
  const last = fit.lastElementChild
  return last !== null && last.getBoundingClientRect().right > fit.getBoundingClientRect().right + 0.5
}

export default function ActionBar({ sections, lead, tail }: ActionBarProps): ReactElement {
  const fitRef = useRef<HTMLDivElement | null>(null)
  const measureRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const overflowButtonRef = useRef<HTMLButtonElement | null>(null)
  const tipRef = useRef<HTMLSpanElement | null>(null)
  const items: BarItem[] = sections.flatMap((section, index) => section.items.map((item) => ({ item, section: index })))
  const [visibleCount, setVisibleCount] = useState(items.length)
  const [menuOpen, setMenuOpen] = useState(false)
  const [tip, setTip] = useState<{ content: string; left: number; top: number } | null>(null)

  // Only what changes a button's width re-plans the overflow. `sections` is a new array on every
  // workspace render, and each replan reads geometry — a forced layout of the whole document,
  // the Slide Browser above included (0.7 s per replan with its full grid drawn).
  const layoutKey = sections.map((s) => s.items.map((i) => `${i.commandId}\u0001${i.label}\u0001${i.icon}\u0001${i.keys ?? ''}`).join('\u0002')).join('\u0003')
  useLayoutEffect(() => {
    const fit = fitRef.current
    const measure = measureRef.current
    if (!fit || !measure) return
    const replan = (): void => {
      const buttons = [...measure.querySelectorAll<HTMLElement>('[data-measure-button]')]
      if (!buttons.length) return
      const left = buttons[0].getBoundingClientRect().left
      const widths = buttons.map((node) => node.getBoundingClientRect().right - left)
      const lastRight = left + widths[widths.length - 1]
      const overflowRight = measure.querySelector<HTMLElement>('[data-measure-overflow]')?.getBoundingClientRect().right ?? lastRight
      const available = fit.getBoundingClientRect().width
      const planned = planButtonOverflow({ available, prefixWidths: widths, overflowChunk: overflowRight - lastRight, tailChunk: 0 }).visible
      const overflowing = actionsExceedFit(fit)
      setVisibleCount(current => planned === current && overflowing && current > 0 ? current - 1 : planned)
    }
    replan()
    const observer = new ResizeObserver(replan)
    observer.observe(fit)
    return () => observer.disconnect()
  }, [layoutKey])

  // The live controls are the final authority on fit. A font or fractional layout change
  // can leave the last button over the view switch even after planning from the hidden row.
  useLayoutEffect(() => {
    const fit = fitRef.current
    if (!fit || visibleCount <= 0 || !actionsExceedFit(fit)) return
    setVisibleCount(current => current === visibleCount ? current - 1 : current)
  }, [visibleCount, layoutKey])

  useLayoutEffect(() => {
    if (!tip || !tipRef.current) return
    const width = tipRef.current.getBoundingClientRect().width
    const left = Math.max(4, Math.min(tip.left - width / 2, window.innerWidth - width - 4))
    tipRef.current.style.left = `${left}px`
  }, [tip])

  const shown = items.slice(0, visibleCount)
  const overflowed = items.slice(visibleCount)
  useEffect(() => {
    if (overflowed.length === 0 && menuOpen) setMenuOpen(false)
  }, [menuOpen, overflowed.length])
  useEffect(() => {
    const escape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setTip(null)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [])
  useEffect(() => {
    if (!menuOpen) return
    const outside = (event: PointerEvent): void => {
      if (!menuRef.current?.contains(event.target as Node) && !overflowButtonRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    window.addEventListener('pointerdown', outside, true)
    return () => window.removeEventListener('pointerdown', outside, true)
  }, [menuOpen])

  const showTip = (button: HTMLButtonElement, content: string): void => {
    const rect = button.getBoundingClientRect()
    setTip({ content, left: rect.left + rect.width / 2, top: rect.bottom + 4 })
  }
  const keepCaret = (event: { preventDefault: () => void }): void => event.preventDefault()
  const button = ({ item }: BarItem): ReactElement => (
    <button
      type="button" key={item.commandId} className="tw-action-bar-btn" data-command={item.commandId}
      disabled={item.disabled} title={item.disabled ? item.tooltip : undefined} aria-label={item.label} onMouseDown={keepCaret}
      onMouseEnter={(event) => showTip(event.currentTarget, item.tooltip)}
      onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) showTip(event.currentTarget, item.tooltip) }}
      onClick={() => { setTip(null); item.run() }}
    ><Icon name={iconFor(item.icon)} size={16} /></button>
  )

  return (
    <div className="tw-action-bar" role="toolbar" aria-label="Action bar" onMouseLeave={() => setTip(null)}>
      {lead && <div className="tw-action-bar-lead">{lead}</div>}
      <div className="tw-action-bar-fit" ref={fitRef}>
        {shown.map((entry, index) => (
          <Fragment key={entry.item.commandId}>
            {index > 0 && entry.section !== shown[index - 1].section && <span className="tw-action-bar-sep" aria-hidden="true" />}
            {button(entry)}
          </Fragment>
        ))}
        {overflowed.length > 0 && (
          <div className="tw-action-bar-tail">
            <span className="tw-action-bar-sep" aria-hidden="true" />
            <button
              type="button" ref={overflowButtonRef} className={`tw-action-bar-btn${menuOpen ? ' is-open' : ''}`}
              aria-haspopup="menu" aria-expanded={menuOpen} aria-label="More actions" onMouseDown={keepCaret}
              onMouseEnter={(event) => showTip(event.currentTarget, 'More actions')}
              onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) showTip(event.currentTarget, 'More actions') }}
              onClick={(event) => {
                setTip(null)
                setMenuOpen(!menuOpen)
                if (event.detail === 0 && !menuOpen) requestAnimationFrame(() => menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus())
              }}
            ><Icon name="more" size={16} /></button>
          </div>
        )}
      </div>
      {tail && <div className="tw-action-bar-end">{tail}</div>}
      {menuOpen && overflowed.length > 0 && (
        <div className="tw-action-bar-menu" role="menu" aria-label="More actions" ref={menuRef}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            setMenuOpen(false)
            overflowButtonRef.current?.focus()
          }}>
          {overflowed.map((entry, index) => (
            <Fragment key={entry.item.commandId}>
              {index > 0 && entry.section !== overflowed[index - 1].section && <div className="tw-action-bar-menu-separator" role="separator" />}
              <button type="button" role="menuitem" data-command={entry.item.commandId}
                className="tw-action-bar-menu-item" disabled={entry.item.disabled} title={entry.item.disabled ? entry.item.tooltip : undefined} onMouseDown={keepCaret}
                onClick={() => { setTip(null); setMenuOpen(false); entry.item.run() }}>
                <Icon name={iconFor(entry.item.icon)} size={15} />
                <span>{entry.item.label}</span>
                {entry.item.keys && <kbd>{entry.item.keys}</kbd>}
              </button>
            </Fragment>
          ))}
        </div>
      )}
      {tip && <span ref={tipRef} className="tw-action-bar-tip" role="tooltip" style={{ top: tip.top, left: tip.left }}>{tip.content}</span>}
      <div className="tw-action-bar-measure-clip" aria-hidden="true">
      <div className="tw-action-bar-measure" ref={measureRef}>
        {items.map((entry, index) => (
          <Fragment key={entry.item.commandId}>
            {index > 0 && entry.section !== items[index - 1].section && <span className="tw-action-bar-sep" />}
            <span className="tw-action-bar-btn" data-measure-button=""><Icon name={iconFor(entry.item.icon)} size={16} /></span>
          </Fragment>
        ))}
        <span className="tw-action-bar-sep" />
        <span className="tw-action-bar-btn" data-measure-overflow=""><Icon name="more" size={16} /></span>
      </div>
      </div>
    </div>
  )
}
