import { useLayoutEffect, useRef } from 'react'
import type { OutlineMergeReview } from '../lib/outlineReconcile'
import ReviewChangedLines from './ReviewChangedLines'
import './OutlineMergeSheet.css'

/** Source comparison for changes without a usable card review. */
export default function OutlineMergeSheet({ review, busy, onApply, onDismiss }: {
  review: OutlineMergeReview; busy: boolean
  onApply(): void; onDismiss(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { element?.close() }
  }, [])
  return <dialog ref={dialog} className="outline-merge-sheet" aria-labelledby="outline-merge-title" aria-describedby="outline-merge-reason" data-testid="outline-merge-sheet"
    onCancel={event => { event.preventDefault(); if (!busy) onDismiss() }}>
    <h2 id="outline-merge-title">This talk was changed outside TalkWeaver</h2>
    <p id="outline-merge-reason">{review.fallback?.reason}</p>
    <div className="outline-merge-conflicts">
      <ReviewChangedLines before={review.fallback?.compareWith ?? review.mine} after={review.disk} />
      <div className="outline-merge-versions">
        <label>In this window<textarea readOnly value={review.mine} /></label>
        <label>On disk<textarea readOnly value={review.disk} /></label>
      </div>
    </div>
    <div className="outline-merge-actions">
      <button type="button" disabled={busy} onClick={onDismiss}>Stay here</button>
      {review.fallback?.canAdopt !== false && <button type="button" disabled={busy} onClick={onApply}>{busy ? 'Loading…' : 'Keep the changes'}</button>}
    </div>
  </dialog>
}
