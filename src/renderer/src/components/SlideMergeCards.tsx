import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, Check, CircleCheck, CodeXml, FileDiff, FileText, HardDrive, Monitor, ShieldCheck, Undo2 } from 'lucide-react'
import { normalizeOutlineMergeText, type SlideMergeChoice, type SlideMergeChoices, type SlideMergeDetails, type SlideMergeDiffSpan, type SlideMergeSide } from '../../../shared/outline-merge'
import { summarizeSlideMerge, WHOLE_TALK_MERGE_KEY, type SlideMergeReview, type SlideMergeReviewRow } from '../../../shared/outline-slide-merge'
import { locateFrontmatter, parseFrontmatterPairs } from '../../../shared/frontmatter-editor'
import { changedAtLabel } from '../lib/outlineDiskChange'
import { openSlideMergeReview } from '../lib/slideMergeTransaction'
import { mergeResultText, mergeSideName, mergeStatusLabel, revealMergeArchive, slideChoiceWarning, slideSourceLabel } from './outlineMergeCopy'
import ReviewChangedLines from './ReviewChangedLines'
import './SlideMergeCards.css'

const sides = ['mine', 'disk'] as const
type Pictures = Partial<Record<SlideMergeSide, Record<number, string>>>
type Choose = (key: string, choice: SlideMergeChoice) => void

function ChoiceButton({ choice, selected, label, description, warning, disabled, onClick }: {
  choice: SlideMergeChoice; selected?: SlideMergeChoice; label: string; description?: string
  warning?: string; disabled: boolean; onClick(): void
}) {
  const hint = warning ?? 'Nothing is discarded.'
  return <button type="button" className="merge-cards-choice" aria-pressed={selected === choice}
    aria-label={label} aria-description={[description, hint].filter(Boolean).join(' ')} disabled={disabled} onClick={onClick}>
    <span className="merge-cards-choice-dot" />
    <span><strong>{label}</strong>
      {description && <span className="merge-cards-choice-description">{description}</span>}
      <span className={warning ? 'merge-cards-warning' : 'merge-cards-safe'}>
        {warning ? <AlertTriangle size={12} /> : <CircleCheck size={12} />}{hint}
      </span>
    </span>
  </button>
}

function WordChanges({ spans }: { spans: readonly SlideMergeDiffSpan[] }) {
  return <div className="merge-cards-diff">
    <div><strong>Word changes</strong> <del>only in this window</del> <ins>only on disk</ins></div>
    <pre>{spans.map((span, i) => {
      const text = span.text.replace(/\n[ \t]*\n+/g, '\n')
      if (span.kind === 'removed') return <del key={i}>{text}</del>
      if (span.kind === 'added') return <ins key={i}>{text}</ins>
      return i === spans.length - 1 ? text.trimEnd() : text
    })}</pre>
  </div>
}

function SourceText({ sources, withChanges = false }: { sources: { base?: string; mine?: string; disk?: string }; withChanges?: boolean }) {
  return <div className="merge-cards-source-text">
    {([...sides, 'base'] as const).map(side => <div key={side}>
      <h4>{side === 'base' ? 'Last save' : mergeSideName[side]}</h4>
      <pre tabIndex={0}>{sources[side] ?? 'Slide absent'}</pre>
    </div>)}
    {withChanges && <ReviewChangedLines before={sources.mine ?? ''} after={sources.disk ?? ''} />}
  </div>
}

function SlidePicture({ row, side, selected, picture, saved, disk }: {
  row: SlideMergeReviewRow; side: SlideMergeSide; selected?: SlideMergeChoice; picture?: Record<number, string>
  saved: string; disk: string
}) {
  const version = row[side]
  const isChosen = selected === side || selected === 'both'
  const tag = selected && (isChosen
    ? !version ? 'Left out of the file' : selected === 'both' && side === 'disk' ? 'Added after it' : 'Goes in the file'
    : version ? 'Not used' : undefined)
  const Icon = side === 'mine' ? Monitor : HardDrive
  const url = version && picture?.[version.line]
  const caption = side === 'mine' ? 'Not in this window' : 'Not in the file'
  return <figure className="merge-cards-picture" data-side={side}>
    <figcaption><Icon size={14} /><div><strong>{mergeSideName[side]}</strong><small>{slideSourceLabel(row, side, saved, disk)}</small></div></figcaption>
    <div className="merge-cards-stage" data-selection={tag ? isChosen ? 'chosen' : 'unused' : undefined}>
      {version && url ? <img src={url} loading="lazy" alt={`${version.title || 'Untitled slide'} — ${mergeSideName[side]}`} />
        : <span>{!version ? caption : picture ? 'Preview unavailable' : 'Loading picture…'}</span>}
      {tag && <small className="merge-cards-picture-tag">{tag}</small>}
    </div>
  </figure>
}

function SlideCard({ row, pictures, selected, chosenByUser, saved, disk, disabled, choose, readOnly }: {
  row: SlideMergeReviewRow; pictures: Pictures; selected?: SlideMergeChoice; chosenByUser: boolean
  saved: string; disk: string; disabled: boolean; choose: Choose; readOnly: boolean
}) {
  const [fullText, setFullText] = useState(false)
  const shown = row.mine ?? row.disk ?? row.base!
  const section = row.sections.mine ?? row.sections.disk ?? row.sections.base
  const reviewRequired = !readOnly && row.defaultChoice === undefined
  const captions = {
    mine: row.mine ? row.base ? "Keep this window's version" : "Keep this window's new slide" : 'Leave it out, as in this window',
    disk: row.disk ? row.base ? 'Take the disk version' : 'Take the new slide from disk' : 'Leave it out, as on disk',
  }
  return <article className="merge-cards-card" data-merge-key={row.key} data-needs-choice={!selected || undefined}>
    <header>
      <span className="merge-cards-pill">{shown.number}</span><h3>{shown.title || 'Untitled slide'}</h3>
      {section && <span>in {section}</span>}
      <span className="merge-cards-pill" data-warning={reviewRequired || undefined}>{mergeStatusLabel[row.status]}</span>
      {!readOnly && <span className="merge-cards-pill" data-warning={!selected || undefined}>
        {!selected ? 'Choose' : chosenByUser ? 'Chosen' : 'Set for you'}
      </span>}
      <button type="button" className="merge-cards-link" aria-expanded={fullText} disabled={disabled} onClick={() => setFullText(!fullText)}>
        <CodeXml size={14} />{fullText ? 'Hide full text' : 'Show full text'}
      </button>
    </header>
    <div className={readOnly ? undefined : "merge-cards-card-body"}>
      <div className="merge-cards-pictures">
        {sides.map(side => <SlidePicture key={side} row={row} side={side} selected={selected} picture={pictures[side]} saved={saved} disk={disk} />)}
      </div>
      {!readOnly && <div className="merge-cards-choices" role="group" aria-label={`Version for ${shown.title}`}>
        {sides.map(side => <ChoiceButton key={side} choice={side} selected={selected} label={captions[side]}
          description={row[side] ? side === 'mine' ? 'The file gets the slide shown under This window.' : 'The file gets the slide shown under On disk.' : 'The slide is left out of the file.'}
          warning={slideChoiceWarning(row, side)} disabled={disabled} onClick={() => choose(row.key, side)} />)}
        {row.mine && row.disk && <ChoiceButton choice="both" selected={selected} label="Keep both (disk version added after)"
          description="The file gets two slides, with the disk version after this window’s version." disabled={disabled} onClick={() => choose(row.key, 'both')} />}
      </div>}
    </div>
    <WordChanges spans={row.diff} />
    {fullText && <SourceText withChanges sources={{ base: row.base?.text, mine: row.mine?.text, disk: row.disk?.text }} />}
  </article>
}

function TalkDetailChanges({ details }: { details: SlideMergeDetails }) {
  const windowSource = normalizeOutlineMergeText(details.mine)
  const diskSource = normalizeOutlineMergeText(details.disk)
  const fields = (text: string) => new Map(parseFrontmatterPairs(text).map(({ key, value }) => [key, value]))
  const mine = fields(windowSource), disk = fields(diskSource)
  const keys = [...new Set([...mine.keys(), ...disk.keys()])].filter(key => mine.get(key) !== disk.get(key))
  const value = (text: string | undefined) => text === undefined ? 'Not set' : text === '' ? 'Empty' : text
  const preamble = (text: string) => {
    const block = locateFrontmatter(text)
    return text.slice(block ? block.to + 1 : 0).replace(/^(?:[ \t]*\n)+|\n+$/g, '')
  }
  const sourceDiff = <ReviewChangedLines before={details.mine} after={details.disk} />
  return <>
    {keys.length > 0 && <table className="merge-cards-detail-fields" aria-label="Changed talk details">
      <thead><tr><th scope="col">Field</th><th scope="col">In this window</th><th scope="col">On disk</th></tr></thead>
      <tbody>{keys.map(key => <tr key={key}>
        <th scope="row">{key[0].toUpperCase() + key.slice(1).replaceAll('_', ' ')}</th>
        <td>{value(mine.get(key))}</td>
        <td>{value(disk.get(key))}</td>
      </tr>)}</tbody>
    </table>}
    {preamble(windowSource) !== preamble(diskSource) && <p>Text before the first slide changed</p>}
    {keys.length > 0 ? <details><summary>Show talk details source changes</summary>{sourceDiff}</details> : sourceDiff}
  </>
}

interface Props {
  path: string; title: string; review: SlideMergeReview; busy: boolean; saving: boolean; stillWriting: boolean; dismissible: boolean
  stale: 'disk' | 'review' | null; error: string | null; wholeTalk: boolean
  onApply(generation: string, choices: SlideMergeChoices): void
  onKeepDisk?(): void
  onPutBack?(): void
  onDismiss(): void
  onRefresh(): void
}

export default function SlideMergeCards({ path, title, review, busy, saving, stillWriting, dismissible, stale, error, wholeTalk, onApply, onKeepDisk, onPutBack, onDismiss, onRefresh }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [choices, setChoices] = useState<SlideMergeChoices>({})
  const [pictures, setPictures] = useState<Pictures>({})
  const [archiveMissing, setArchiveMissing] = useState(false)
  const archive = review.recovery
  const readOnly = !archive
  const whole = wholeTalk || review.duplicateIds.length > 0
  const [fullText, setFullText] = useState(false)
  const wholeChoice = choices[WHOLE_TALK_MERGE_KEY]
  const effectiveChoices = whole ? wholeChoice ? { [WHOLE_TALK_MERGE_KEY]: wholeChoice } : {} : choices
  const summary = summarizeSlideMerge(review, effectiveChoices)
  const ready = whole ? !!wholeChoice : !summary.unresolved.length
  const waiting = review.rows.filter(row => summary.unresolved.includes(row.key)).length
  const otherWaiting = summary.unresolved.length - waiting
  const waitingText = whole ? wholeChoice ? 'Whole version chosen' : 'Choose a whole version'
    : waiting ? `${waiting} ${waiting === 1 ? 'slide needs' : 'slides need'} your choice${otherWaiting ? ' · Also review the talk details or slide order' : ''}`
    : otherWaiting ? 'Review the talk details or slide order' : 'Every slide has a choice'
  const saved = changedAtLabel(review.lastSavedAt)
  const disk = changedAtLabel(review.diskChangedAt) + (new Date(review.diskChangedAt).toDateString() === new Date().toDateString() ? ' today' : '')
  const total = review.rows.length + review.unchanged
  const rowsByChoice = useMemo(() => [
    { label: 'Slides that need your choice', rows: review.rows.filter(row => !row.defaultChoice) },
    { label: 'Slides set to keep the change', rows: review.rows.filter(row => !!row.defaultChoice) },
  ], [review.rows])

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    element.showModal()
    const release = openSlideMergeReview()
    heading.current?.focus({ preventScroll: true })
    return () => { release(); element.close() }
  }, [])
  useEffect(() => {
    if (whole) return
    let current = true
    for (const side of sides) {
      void window.tw.talk.slideMergePictures(path, review.generation, side).catch(() => ({}))
        .then(pictures => { if (current) setPictures(previous => ({ ...previous, [side]: pictures })) })
    }
    return () => { current = false }
  }, [path, review.generation, whole])

  const choose: Choose = (key, choice) => setChoices(previous => ({ ...previous, [key]: choice }))
  function nextChoice(): void {
    setFullText(false)
    requestAnimationFrame(() => {
      const first = dialog.current?.querySelector<HTMLElement>('[data-needs-choice] .merge-cards-choice:not(:disabled)')
      first?.focus({ preventScroll: true })
      first?.closest('[data-needs-choice]')?.scrollIntoView({ block: 'start' })
    })
  }
  function choicePair(key: string, selected: SlideMergeChoice | undefined, mine: string, disk: string, mineWarning?: string, diskWarning?: string): ReactNode {
    return <div className="merge-cards-choice-pair">
      <ChoiceButton choice="mine" selected={selected} label={mine} warning={mineWarning} disabled={busy} onClick={() => choose(key, 'mine')} />
      <ChoiceButton choice="disk" selected={selected} label={disk} warning={diskWarning} disabled={busy} onClick={() => choose(key, 'disk')} />
    </div>
  }

  const decideLater = stillWriting ? 'Close this review. The merge will keep saving.'
    : readOnly ? 'The file and this window stay as they are.'
      : 'Nothing is written. The disk version stays in the file and this window keeps your unsaved text.'
  const details = review.details
  const order = review.order
  const singleSlideName = onPutBack && review.rows[0]?.mine?.title
  const keepLabel = onPutBack ? 'Keep the change' : 'Keep the changes'
  return <dialog ref={dialog} className="merge-cards" aria-labelledby="merge-cards-title" data-testid="outline-merge-sheet"
    onCancel={event => { event.preventDefault(); if (dismissible) onDismiss() }}
    onClose={event => {
      const element = event.currentTarget
      if (!element.isConnected || element.open) return
      // React owns dismissal. A native close request can arrive while Save is still rendering.
      element.showModal()
      heading.current?.focus({ preventScroll: true })
    }}>
    <header className="merge-cards-titlebar tw-window-drag">
      <FileDiff size={17} /><h2 id="merge-cards-title" ref={heading} tabIndex={-1}>{singleSlideName ? `“${singleSlideName}” was changed outside TalkWeaver` : 'This talk was changed outside TalkWeaver'}</h2>
      <span className="merge-cards-talk-title" title={title}>{title}</span>
      {!whole && <button type="button" disabled={busy} onClick={() => { setFullText(!fullText); body.current?.scrollTo(0, 0) }}>
        <CodeXml size={15} />{fullText ? 'Back to the slides' : 'Show full text of both versions'}
      </button>}
    </header>
    <div className="merge-cards-summary">
      <div className="merge-cards-headline">
        <h3>{review.rows.length} of {total} slides {review.rows.length === 1 ? 'differs' : 'differ'}</h3>
        <span>between this window and the file on disk</span>
        {!readOnly && <button type="button" className="merge-cards-pill" data-warning={!ready || undefined} disabled={busy || ready || whole} onClick={nextChoice}>
          {ready ? <Check size={14} /> : <AlertTriangle size={14} />}{waitingText}
        </button>}
      </div>
      <div className="merge-cards-counts">
        {Object.entries(mergeStatusLabel).map(([status, label]) => {
          const count = review.rows.filter(row => row.status === status).length
          return count > 0 && <span key={status} className="merge-cards-pill"><strong>{count}</strong> {label.toLowerCase()}</span>
        })}
      </div>
      <div className="merge-cards-sources">
        <span><Monitor size={14} /><strong>This window</strong> {readOnly ? `Last saved at ${saved}.` : `Edited since the last save at ${saved}.`}</span>
        <span><HardDrive size={14} /><strong>On disk</strong> {review.fileName} changed at {disk}.</span>
      </div>
      {(stale || error) && <div className="merge-cards-notice" role="status">
        {stale === 'disk' && <strong>Changed again on disk</strong>}
        {error && <span>{error}</span>}
        {stale && <button type="button" disabled={busy} onClick={onRefresh}>{busy ? 'Refreshing…' : 'Refresh review'}</button>}
      </div>}
    </div>
    <div className="merge-cards-body" ref={body}>
      {whole ? <section className="merge-cards-meta" data-needs-choice={!wholeChoice || undefined}>
        <div><strong>The slides cannot be matched one by one.</strong>
          <p>Choose a whole version. The other version stays in the recovery copy.</p></div>
        {choicePair(WHOLE_TALK_MERGE_KEY, wholeChoice, "Keep this window's whole talk", 'Take the whole talk from disk',
          'Discards every change made on disk.', 'Discards every edit you made in this window since the last save.')}
      </section> : <>
        {details && <section className="merge-cards-meta merge-cards-talk-details" aria-label="Talk details"
          data-needs-choice={!readOnly && summary.unresolved.includes(details.key) || undefined}>
          <div><FileText size={15} /><strong>Talk details</strong> <span className="merge-cards-pill">{mergeStatusLabel[details.status]}</span></div>
          <TalkDetailChanges details={details} />
          {!readOnly && choicePair(details.key, choices[details.key] ?? details.defaultChoice, "Keep this window's talk details", 'Take the talk details from disk',
            details.status !== 'changed-here' ? 'Discards the change made on disk to the talk details.' : undefined,
            details.diskDiscardsWindowEdits ? 'Discards your edit to the talk details.' : undefined)}
        </section>}
        {order && <section className="merge-cards-meta" data-needs-choice={!readOnly && summary.unresolved.includes(order.key) || undefined}>
          <div><strong>Slide order</strong> <span className="merge-cards-pill">{mergeStatusLabel[order.status]}</span></div>
          {!readOnly && choicePair(order.key, choices[order.key] ?? order.defaultChoice, "Keep this window's slide order", 'Take the slide order from disk',
            order.status !== 'changed-here' ? 'Discards the slide order on disk.' : undefined,
            order.status !== 'changed-on-disk' ? 'Discards your slide order.' : undefined)}
        </section>}
      </>}
      {(fullText || whole) ? <SourceText sources={review.sources} /> : rowsByChoice.map(group => group.rows.length > 0 &&
        <section key={group.label} className="merge-cards-group" aria-label={group.label}>
          {review.rows.length > 1 && <h3>{group.label} <span>{group.rows.length}</span></h3>}
          {group.rows.map(row => <SlideCard key={row.key} row={row} pictures={pictures}
            selected={readOnly ? undefined : choices[row.key] ?? row.defaultChoice} readOnly={readOnly} chosenByUser={Object.hasOwn(choices, row.key)} saved={saved} disk={disk} choose={choose} disabled={busy} />)}
        </section>)}
    </div>
    <footer className="merge-cards-footer">
      {archive ? <div className="merge-cards-receipt">
        <p role="status" className={ready ? undefined : 'merge-cards-warning'}>
          {stillWriting ? 'Still writing the merge… Editing is paused until the save finishes.' : saving ? 'Saving the merge… Editing is paused.' : ready
            ? <>After applying: <strong>{mergeResultText(summary)}</strong> {summary.unchanged} unchanged. The file will have {summary.total} {summary.total === 1 ? 'slide' : 'slides'}.</>
            : <><AlertTriangle size={14} /><strong>{waitingText}.</strong> {!whole && <button className="merge-cards-link" type="button" disabled={busy} onClick={nextChoice}>Show the next one</button>}</>}
        </p>
        <p><ShieldCheck size={13} /><span>Recovery saved at {changedAtLabel(archive.savedAt)} with all three versions: last save, this window and disk. <button type="button" className="merge-cards-link" disabled={busy}
          onClick={() => { void revealMergeArchive(archive.path).then(setArchiveMissing) }}>Show recovery copy</button></span></p>
        {archiveMissing && <p role="status">The recovery copy could not be opened. It may have expired.</p>}
        <p><Undo2 size={13} /><span>Undo (⌘Z) restores this window. After Undo and autosave, disk edits are in the recovery copy. Older copies are kept for up to 14 days (20 copies per talk).</span></p>
      </div> : <p className="merge-cards-receipt">Bring the disk version into this window.</p>}
      <div className="merge-cards-footer-actions">
        <button type="button" disabled={!dismissible} onClick={onDismiss} aria-label="Decide later" aria-description={decideLater}>
          <strong>Decide later</strong><small>{decideLater}</small>
        </button>
        {onPutBack && <button type="button" onClick={onPutBack} disabled={busy || !!stale}>Put it back</button>}
        {readOnly ? <button type="button" className="merge-cards-apply" onClick={onKeepDisk} disabled={busy || !!stale || !onKeepDisk}>{keepLabel}</button>
          : <button type="button" className="merge-cards-apply" disabled={busy || !!stale || !ready} onClick={() => onApply(review.generation, effectiveChoices)}
          aria-label={saving ? 'Saving the merge' : 'Apply to the file'}>
          <strong><Check size={15} />{stillWriting ? 'Still writing…' : saving ? 'Saving the merge…' : 'Apply to the file'}</strong>
          <small>{saving ? 'Editing is paused' : stale ? 'Refresh the review first' : ready ? `Saves the talk with ${summary.total} ${summary.total === 1 ? 'slide' : 'slides'}` : waiting ? `Choose for ${waiting} more ${waiting === 1 ? 'slide' : 'slides'} first` : 'Finish choosing first'}</small>
        </button>}
      </div>
    </footer>
  </dialog>
}
