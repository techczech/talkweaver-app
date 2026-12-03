import { copyLink, linkCopyMessage } from '../lib/copy-link'
import { notify } from '../lib/notify'
import { handoutAddressLabel } from '../../../shared/publish-status'
import { AgentSkillMark } from './AgentSkillOffer'
import { useState, useEffect, useRef, type ReactNode } from 'react'
import { MapPin } from 'lucide-react'
import type { Place } from '../../../shared/place.ts'
import { publishDiagnosticTitle, type PublishDiagnostic } from '../../../shared/publish-diagnostic'
import { placeChipView } from './placeChipModel'
import { APP_VERSION } from '../buildInfo'
import { formatTalkDates, type TalkDates } from '../lib/talkFacts'
import { UpdateAnswerNote, UpdateMarks } from './UpdateNotices'
import { STATUS_NOTICE_SLOT_EVENT } from '../lib/notify'

// The bar's widths (px) at which an item drops (R17).
const STATUS_DATES_FROM_PX = 900
const STATUS_WORDS_FROM_PX = 780
const STATUS_AGENT_FULL_FROM_PX = 860
const STATUS_AGENT_FROM_PX = 560

interface Props {
  workspace?: boolean
  caretPath?: string
  slideCount?: number | null
  wordCount?: number
  lastSaved?: Date | null
  /** Unsaved edits pending (autosave debounce) or a save was refused/failed. */
  dirty?: boolean
  saveStalled?: boolean
  compiling?: boolean
  buildStatus?: 'idle' | 'building' | 'done' | 'error'
  buildPath?: string | null
  /** What the chip says when `buildStatus` is 'error' (a failed publish is not a failed build). */
  buildErrorLabel?: string
  publishIssue?: { diagnostic: PublishDiagnostic; onClick: () => void } | null
  /** Created/edited/delivered for the active talk (T29) — nothing renders until loaded. */
  dates?: TalkDates | null
  /** Version-only bar for the no-talk-open empty state. */
  minimal?: boolean
  /** The talk's next planned Run and pre-work chips (round-3 P3, P5). */
  runChips?: ReactNode
  /** The next Run's chip, at the right end of the bar (work-files ticket 21). */
  runChip?: ReactNode
  /** Share for comments: "Shared for comments · <link>" while the talk is shared; click reopens the sheet. */
  shared?: { label: string; title?: string; error?: boolean; paused?: boolean; ended?: boolean; onClick?: () => void } | null
  /** The place chip (onboarding ticket 02): where the caret is and how many actions apply there. */
  placeChip?: { place: Place; count: number; chord: string; visible: boolean; onActivate: () => void } | null
  /** The slot at the bar's right end where the collapsed Slide Scratchpad pill is drawn (R17). */
  pillSlot?: (el: HTMLElement | null) => void
  /** The disk-change notice as a warning chip (R2), in front of the notice slot. */
  diskNotice?: ReactNode
}

/** The notice slot: notices (toasts) are drawn here, in the bar, instead of floating over the content (R2, R17). */
function noticeSlot(el: HTMLElement | null): void {
  window.dispatchEvent(new CustomEvent<HTMLElement | null>(STATUS_NOTICE_SLOT_EVENT, { detail: el }))
}

function formatAge(d: Date): string {
  const secs = Math.round((Date.now() - d.getTime()) / 1000)
  if (secs < 5) return 'Saved just now'
  if (secs < 60) return `Saved ${secs}s ago`
  const mins = Math.round(secs / 60)
  if (mins < 60) return `Saved ${mins}m ago`
  return `Saved ${Math.round(mins / 60)}h ago`
}

function basename(p: string): string {
  return p.replace(/\\/g, '/').split('/').pop() ?? p
}

export default function StatusBar({
  workspace = false,
  caretPath,
  slideCount = null,
  wordCount = 0,
  lastSaved = null,
  dirty = false,
  saveStalled = false,
  compiling = false,
  buildStatus = 'idle',
  buildPath = null,
  buildErrorLabel = 'Build failed',
  publishIssue = null,
  dates = null,
  minimal = false,
  shared = null,
  runChips = null,
  runChip = null,
  placeChip = null,
  pillSlot,
  diskNotice = null,
}: Props) {
  const [, tick] = useState(0)
  // The bar's width, for the chip's absorption steps (placeChipModel).
  const barRef = useRef<HTMLDivElement | null>(null)
  const [barWidth, setBarWidth] = useState<number | null>(null)
  useEffect(() => {
    const bar = barRef.current
    if (!bar || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setBarWidth(Math.round(bar.clientWidth)))
    observer.observe(bar)
    setBarWidth(Math.round(bar.clientWidth))
    return () => observer.disconnect()
  }, [])
  const chip = placeChip ? placeChipView({ ...placeChip, minimal, barWidth }) : null
  // R17: items give way in a fixed order as the bar narrows: the dates, the word count, the agent notice's words (a
  // short chip), then the notice itself; the place chip's own two steps (placeChipModel) and the saved state stay.
  const wide = barWidth ?? Number.POSITIVE_INFINITY
  const showDates = wide >= STATUS_DATES_FROM_PX
  const showWords = wide >= STATUS_WORDS_FROM_PX
  const agentCompact = wide < STATUS_AGENT_FULL_FROM_PX
  const agentHidden = wide < STATUS_AGENT_FROM_PX

  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [])

  // Keep showing the last known count while a recompile is in flight — `compiling` flips true on
  // every keystroke (the compile itself is debounced), so blanking here made the count read "—"
  // almost permanently while typing. A trailing ellipsis marks the in-flight state instead.
  const slideLabel =
    slideCount === null ? '—' : `${slideCount} slides${compiling ? '…' : ''}`
  const wordLabel = `${wordCount} words`
  const savedLabel = dirty ? '● Unsaved' : lastSaved ? formatAge(lastSaved) : '—'

  // Talk dates (T29): `Created … · Edited … · Delivered never|<date>` right after the slide
  // count. Each date carries the full date+time as its title; nothing renders until the
  // talk's metadata has loaded (no placeholder dashes).
  const dateParts = minimal || !dates ? [] : formatTalkDates(dates)

  // buildPath is a filesystem path for local builds and an https URL after a publish — the chip
  // must say which it is, and clicking a URL must open the browser (shell.openPath is a no-op on
  // URLs, which made the one persistent record of a publish a dead control).
  const buildIsUrl = Boolean(buildPath && /^https?:\/\//.test(buildPath))
  const showBuild = buildStatus !== 'idle'
  const buildLabel =
    buildStatus === 'building'
      ? 'Building…'
      : buildStatus === 'done'
        ? buildPath
          ? buildIsUrl
            ? `Published ✓ ${handoutAddressLabel(buildPath)}`
            : `Built ✓ ${basename(buildPath)}`
          : 'Built'
        : buildStatus === 'error'
          ? buildErrorLabel
          : ''

  const buildIsClickable = buildStatus === 'done' && buildPath !== null

  function handleBuildClick() {
    if (!buildIsClickable || !buildPath) return
    if (buildIsUrl) window.tw?.shell?.openExternal?.(buildPath)
    else window.tw?.shell?.openPath?.(buildPath)
  }

  return (
    <div style={workspace ? { ...styles.bar, height: 28 } : styles.bar} ref={barRef}>
      <div style={styles.left}>
        {caretPath && <><span className="workspace-caret-path" title={caretPath}>{caretPath}</span><span style={styles.sep}>|</span></>}
        {chip?.show && placeChip && (
          <>
            <button
              type="button"
              className="tw-place-chip"
              style={styles.place}
              title={chip.title}
              data-testid="status-place"
              data-place={placeChip.place}
              data-layout={chip.layout}
              // Keep the keyboard where it is: the chip acts on that place, as ⌘K would.
              onMouseDown={(event) => event.preventDefault()}
              onClick={placeChip.onActivate}
            >
              <MapPin size={11} aria-hidden="true" style={styles.placeIcon} />
              <span>{chip.text}</span>
              <kbd style={styles.placeKey}>{chip.chord}</kbd>
            </button>
            <span style={styles.sep}>|</span>
          </>
        )}
        <span
          style={styles.build}
          title={`TalkWeaver ${APP_VERSION}`}
        >
          v{APP_VERSION}
        </span>
        <UpdateMarks />
        <AgentSkillMark compact={agentCompact} hidden={agentHidden} />
        {!minimal && (
          <>
            <span style={styles.sep}>|</span>
            <span style={styles.item}>{slideLabel}</span>
            {showDates && dateParts.length > 0 && (
              <>
                <span style={styles.sep}>|</span>
                <span style={styles.truncatedItem}>
                  {dateParts.map((part, index) => (
                    <span key={part.text}>
                      {index > 0 && ' · '}
                      <span title={part.title}>{part.text}</span>
                    </span>
                  ))}
                </span>
              </>
            )}
            {runChips}
            {showWords && (
              <>
                <span style={styles.sep}>|</span>
                <span style={styles.item}>{wordLabel}</span>
              </>
            )}
            <span style={styles.sep}>|</span>
            <span style={styles.truncatedItem} title={savedLabel} data-status-saved data-save-stalled={dirty && saveStalled ? true : undefined}>{savedLabel}</span>
          </>
        )}
      </div>

      {(showBuild || publishIssue || (!minimal && (shared || runChip))) && (
        <div style={styles.right}>
          {!minimal && runChip && <span style={{ marginRight: shared || showBuild || publishIssue ? '6px' : 0, display: 'inline-flex' }}>{runChip}</span>}
          {shared && !minimal && (
            <button
              type="button"
              onClick={shared.onClick}
              style={{ ...styles.chip, ...styles.chipBtn, ...(shared.ended ? styles.chipEnded : shared.paused ? styles.chipPaused : shared.error ? styles.chipError : styles.chipShared), marginRight: showBuild || publishIssue ? '6px' : 0 }}
              title={shared.title}
              data-testid="status-shared"
              data-paused={shared.paused ? 'true' : undefined}
              data-ended={shared.ended ? 'true' : undefined}
            >
              {shared.label}
            </button>
          )}
          {publishIssue && <button type="button" onClick={publishIssue.onClick} aria-haspopup="dialog"
            style={{ ...styles.chip, ...styles.chipBtn, ...(publishIssue.diagnostic.kind === 'cancelled' ? styles.chipEnded : styles.chipError),
              marginRight: showBuild ? '6px' : 0 }}>
            {publishDiagnosticTitle(publishIssue.diagnostic)}
          </button>}
          {!showBuild ? null : buildIsClickable ? (
            <><button
              onClick={handleBuildClick}
              style={{ ...styles.chip, ...styles.chipDone, ...styles.chipBtn }}
              title={buildIsUrl && buildPath ? handoutAddressLabel(buildPath) : buildPath ?? undefined}
            >
              {buildLabel}
            </button>{buildIsUrl && buildPath && <button type="button" style={{ ...styles.chip, ...styles.chipBtn }} onClick={() => {
              void copyLink(buildPath).then(copied => notify(linkCopyMessage(copied), copied ? 'success' : 'warning'))
            }}>Copy link</button>}</>
          ) : (
            <span
              style={{
                ...styles.chip,
                ...(buildStatus === 'building' ? styles.chipBuilding : {}),
                ...(buildStatus === 'error' ? styles.chipError : {}),
              }}
            >
              {buildLabel}
            </span>
          )}
        </div>
      )}
      {!minimal && diskNotice}
      <span ref={noticeSlot} style={styles.noticeSlot} data-status-notice-slot />
      {pillSlot && <span ref={pillSlot} style={styles.pillSlot} data-status-pill-slot />}
      <UpdateAnswerNote />
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  bar: {
    height: 'var(--status-height)',
    display: 'flex',
    alignItems: 'center',
    padding: '0 12px',
    fontSize: '11px',
    color: 'var(--faint)',
    background: 'var(--panel)',
    borderTop: '1px solid var(--line)',
    flexShrink: 0,
    userSelect: 'none',
  },
  left: {
    display: 'flex',
    alignItems: 'center',
    gap: '0',
    overflow: 'hidden',
    minWidth: 0,
    flex: '1 1 0',
    whiteSpace: 'nowrap',
  },
  right: {
    display: 'flex',
    alignItems: 'center',
    flexShrink: 1,
    minWidth: 0,
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    marginLeft: '8px',
  },
  noticeSlot: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    marginLeft: '8px',
  },
  pillSlot: {
    display: 'inline-flex',
    alignItems: 'center',
    flexShrink: 0,
    marginLeft: '8px',
  },
  item: {
    color: 'var(--muted)',
    whiteSpace: 'nowrap',
  },
  truncatedItem: {
    color: 'var(--muted)',
    whiteSpace: 'nowrap',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  build: {
    color: 'var(--faint)',
    whiteSpace: 'nowrap',
    fontFamily: 'var(--font-mono)',
    fontSize: '10.5px',
    cursor: 'default',
  },
  sep: {
    margin: '0 8px',
    color: 'var(--line)',
  },
  place: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    flexShrink: 0,
    height: '18px',
    padding: '0 3px 0 6px',
    border: '1px solid color-mix(in srgb, var(--oxford) 35%, var(--line))',
    borderRadius: '4px',
    background: 'color-mix(in srgb, var(--oxford) 6%, transparent)',
    color: 'var(--accent-text)',
    fontFamily: 'inherit',
    fontSize: '11px',
    fontWeight: 500,
    whiteSpace: 'nowrap',
    cursor: 'pointer',
  },
  placeIcon: {
    flexShrink: 0,
  },
  placeKey: {
    fontFamily: 'var(--font-mono)',
    fontSize: '10px',
    padding: '0 4px',
    border: '1px solid var(--line)',
    borderRadius: '3px',
    background: 'var(--panel)',
    color: 'var(--muted)',
    lineHeight: '14px',
  },
  chip: {
    fontSize: '11px',
    padding: '1px 6px',
    borderRadius: '4px',
    whiteSpace: 'nowrap',
    lineHeight: '1.5',
  },
  chipEnded: {
    color: 'var(--muted)',
    background: 'color-mix(in srgb, var(--muted) 14%, transparent)',
  },
  chipPaused: {
    color: 'var(--amber)',
    background: 'var(--amber-bg)',
  },
  chipShared: {
    color: 'var(--accent-text)',
    background: 'color-mix(in srgb, var(--oxford) 8%, transparent)',
  },
  chipBuilding: {
    color: 'var(--muted)',
    background: 'color-mix(in srgb, var(--muted) 12%, transparent)',
  },
  chipDone: {
    color: 'var(--green)',
    background: 'color-mix(in srgb, var(--green) 10%, transparent)',
  },
  chipError: {
    color: 'var(--crimson)',
    background: 'color-mix(in srgb, var(--crimson) 10%, transparent)',
  },
  chipBtn: {
    border: 'none',
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
}
