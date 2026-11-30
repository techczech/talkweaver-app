import { useMemo } from 'react'
import OutlineMergeSheet from './OutlineMergeSheet'
import SlideMergeCards from './SlideMergeCards'
import { singleSlideDiskReview } from '../lib/slideDiskReview'
import type { OutlineDiskChangeState } from './useOutlineDiskChange'

export default function OutlineDiskReview({ guard, path, title }: { guard: OutlineDiskChangeState; path: string; title: string }) {
  const { mergeReview, slideReview } = guard
  const keepDisk = mergeReview ? () => guard.applyMerge(mergeReview.generation, {}) : undefined
  const canPutBack = useMemo(() => mergeReview && slideReview && !slideReview.recovery && singleSlideDiskReview(mergeReview),
    [mergeReview, slideReview])
  if (slideReview) {
    const putBack = mergeReview && canPutBack
      ? () => guard.applyMerge(mergeReview.generation, {}, 'put-back') : undefined
    return <SlideMergeCards key={slideReview.generation} path={path} title={title}
      review={slideReview} busy={guard.busy} saving={guard.savingMerge} stale={guard.slideReviewStale}
      error={guard.slideReviewError} wholeTalk={guard.slideReviewWholeTalk}
      stillWriting={guard.stillWritingMerge} dismissible={guard.slideReviewDismissible}
      onApply={guard.applySlideReview} onKeepDisk={keepDisk} onPutBack={putBack}
      onDismiss={guard.dismissMerge} onRefresh={guard.refreshSlideReview} />
  }
  if (!mergeReview?.fallback || !keepDisk) return null
  return <OutlineMergeSheet key={mergeReview.generation} review={mergeReview}
    busy={guard.busy} onApply={keepDisk} onDismiss={guard.dismissMerge} />
}
