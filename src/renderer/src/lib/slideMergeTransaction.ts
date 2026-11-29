import { invertedEffects, isolateHistory } from '@codemirror/commands'
import { StateEffect, type EditorState, type Transaction } from '@codemirror/state'
import { normalizeOutlineMergeText } from '../../../shared/outline-merge.ts'
import type { SlideMergeApplyResult } from '../../../shared/outline-slide-merge.ts'
import { replaceDocTransaction } from './replaceDocTransaction.ts'

let openReviews = 0
export function openSlideMergeReview(): () => void {
  openReviews++
  return () => { openReviews-- }
}

export function isSlideMergeReviewOpen(): boolean {
  return openReviews > 0
}

// The main process's final result can settle the editor queue if its individual write reply
// never arrives. A progress reply must never settle the editor's write.
const saves = new Map<string, Promise<SlideMergeApplyResult>>()
export function trackSlideMergeSave(generation: string, reply: Promise<SlideMergeApplyResult>): Promise<SlideMergeApplyResult> {
  saves.set(generation, reply)
  return reply.finally(() => { if (saves.get(generation) === reply) saves.delete(generation) })
}

export function slideMergeSaveReply(generation: string): Promise<SlideMergeApplyResult> | undefined {
  return saves.get(generation)
}

const unchangedMerge = StateEffect.define<null>()
export const slideMergeHistory = invertedEffects.of(transaction =>
  transaction.effects.some(effect => effect.is(unchangedMerge)) ? [unchangedMerge.of(null)] : [])

/** Even when the choices keep the exact window text, Undo stops at the merge. */
export function slideMergeTransaction(state: EditorState, text: string): Transaction {
  const spec = replaceDocTransaction(state.doc.toString(), normalizeOutlineMergeText(text), { ownUndoStep: true })
  return state.update(spec ?? { effects: unchangedMerge.of(null), annotations: isolateHistory.of('full') })
}
