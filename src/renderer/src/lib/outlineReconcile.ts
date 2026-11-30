import { mergeOutline, resolveOutlineMerge, normalizeOutlineMergeText, type OutlineMerge } from '../../../shared/outline-merge.ts'
import type { OutlineDiskResolverDeps } from './outlineDiskChange.ts'

export interface OutlineMergeReview {
  generation: number; base: string; mine: string; disk: string; hash: string; merge: OutlineMerge; recoveryPath?: string
  fallback?: { reason: string; compareWith: string; canAdopt: boolean }
}
export interface OutlineReconcileDeps extends OutlineDiskResolverDeps {
  readBase(outlinePath: string): string | null
  preserve(outlinePath: string, snapshot: { base: string; mine: string; disk: string; draft?: string }): Promise<string | null>
}
export type ReconcileResult =
  | { kind: 'ready' | 'conflict'; review: OutlineMergeReview }
  | { kind: 'saved' | 'reloaded' | 'retry' | 'removed' | 'ignored' }
  | { kind: 'error'; error: string; recoveryFailed?: boolean }
let reviewGeneration = 0
const error = (e: unknown): ReconcileResult => ({ kind: 'error', error: e instanceof Error ? e.message : String(e) })
const preserve = async (path: string, snapshot: { base: string; mine: string; disk: string; draft?: string }, deps: OutlineReconcileDeps): Promise<string | null> => {
  try { return await deps.preserve(path, snapshot) } catch { return null }
}
const recoveryError = (message: string): ReconcileResult => ({ kind: 'error', error: message, recoveryFailed: true })
const unchanged = (path: string, review: OutlineMergeReview, deps: OutlineReconcileDeps): boolean =>
  deps.readBuffer(path) === review.mine && deps.readBase(path) === review.base

export function outlineMergeReview(base: string, mine: string, disk: string, hash: string): OutlineMergeReview {
  return { generation: ++reviewGeneration, base, mine, disk, hash, merge: mergeOutline(base, mine, disk) }
}

export async function prepareOutlineMerge(path: string, deps: OutlineReconcileDeps, previewOnly = false): Promise<ReconcileResult> {
  try {
    await deps.settled(path)
    if (deps.store.get(path)?.kind === 'partial') return { kind: 'ignored' }
    const base = deps.readBase(path), mine = deps.readBuffer(path)
    if (base === null || mine === null) return { kind: 'ignored' }
    const reported = deps.store.get(path)
    const disk = await deps.diskVersion(path)
    if (!disk) return { kind: 'removed' }
    const pending = deps.store.get(path)
    // A later notification wins over this read. Otherwise the stable snapshot supersedes
    // the old watcher report without accepting it as the guarded write baseline.
    if (pending !== reported && pending?.hash !== disk.hash) return { kind: 'retry' }
    if (pending?.kind === 'changed' && pending.hash !== disk.hash) {
      deps.store.report({ outlinePath: path, kind: 'changed', hash: disk.hash, changedAt: Date.now() })
    }
    const review = outlineMergeReview(base, mine, disk.text, disk.hash)
    if (!unchanged(path, review, deps)) return { kind: 'retry' }
    if (!previewOnly && mine !== base) {
      const kept = await preserve(path, review, deps)
      if (!kept) return recoveryError('Could not keep both versions in recovery. Nothing was changed; retry the merge.')
      review.recoveryPath = kept
      if (!unchanged(path, review, deps)) return { kind: 'retry' }
    }
    return { kind: review.merge.conflicts.length ? 'conflict' : 'ready', review }
  } catch (e) { return error(e) }
}

export async function applyOutlineMerge(path: string, review: OutlineMergeReview, choices: Record<string, string>, deps: OutlineReconcileDeps, decision: 'merge' | 'put-back' = 'merge'): Promise<ReconcileResult> {
  const text = decision === 'put-back' ? review.mine : resolveOutlineMerge(review.merge, choices)
  if (text === null) return error('Choose or edit each conflicting slide before applying the merge.')
  try {
    await deps.settled(path)
    if (!unchanged(path, review, deps)) return { kind: 'retry' }
    // Preserve a manually edited result too. A failed archive never advances the disk baseline.
    if (review.merge.conflicts.length || decision === 'put-back') {
      if (!await preserve(path, { ...review, draft: text }, deps)) return recoveryError('Could not keep the merge result in recovery. Nothing was changed.')
      if (!unchanged(path, review, deps)) return { kind: 'retry' }
    }
    const disk = await deps.diskVersion(path)
    if (!disk) return { kind: 'removed' }
    if (disk.hash !== review.hash) return { kind: 'retry' }
    // Adoption and acknowledgement occupy one queue turn. Typing can continue on the adopted
    // document, but the exact disk document cannot report clean while acceptance is outstanding.
    const keepPending = text !== normalizeOutlineMergeText(review.disk)
    let revision: number | undefined
    const adopted = await deps.queue(path, async (): Promise<ReconcileResult | null> => {
      if (!unchanged(path, review, deps)) return { kind: 'retry' }
      if (!deps.replaceBuffer(path, text, {
        fromDisk: true, diskBase: review.disk, diskHash: review.hash,
        diskAcceptance: keepPending ? undefined : 'pending',
      })) return error('The talk is no longer ready in its editor. Retry the merge.')
      revision = keepPending ? undefined : deps.revision?.()
      const accepted = await deps.accept(path, review.hash, { keepPending, revision })
      if (!accepted.ok) {
        if (accepted.change) deps.store.report(accepted.change)
        if (accepted.change?.kind === 'partial') return error('A save failed halfway. The full editor text is kept; use Save again in the disk notice.')
        if (accepted.change?.kind === 'removed') return { kind: 'removed' }
        return accepted.error ? error(accepted.error) : { kind: 'retry' }
      }
      if (!keepPending) deps.confirmDiskBuffer?.(path, review.hash)
      return null
    })
    if (adopted) return adopted
    if (!keepPending) {
      deps.store.clear(path, review.hash)
      // A clean reload has no local changes to archive or discard. An earlier session's
      // unsaved recovery copy stays available even when its folder is currently unwritable.
      if (review.mine !== review.base && deps.readBuffer(path) === text && deps.revision?.() === revision) {
        await deps.discardRecovery?.(path)
      }
      return { kind: review.mine === review.base ? 'reloaded' : 'saved' }
    }
    if (!await deps.saveBuffer(path)) return error('The merged text is in the editor and recovery, but could not be saved. Retry after checking the disk notice.')
    deps.store.clear(path, review.hash)
    return { kind: 'saved' }
  } catch (e) { return error(e) }
}
