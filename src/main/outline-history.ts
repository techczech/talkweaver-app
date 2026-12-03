import { statSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import type { SlideOrigin } from './cross-vault-insert.ts'
import { trackWrite, waitForWrites } from './write-queues.ts'

type Outline = { compilerDir: string; vaultRoot: string; outlinePath: string; content: string; now: number }
export type HistoryRecord = Outline & {
  lineageHints?: Map<string, string> | null
  originHints?: Map<string, SlideOrigin> | null
  provenance?: { vaultId: string; file: string }
}
type HistorySeal = Outline & { reason: string }
type HistoryAdoption = Outline & { id: string; versionMarkdown: string }
export type OutlineHistoryJob =
  | ({ kind: 'record' } & HistoryRecord)
  | ({ kind: 'seal' } & HistorySeal)
  | ({ kind: 'adopt' } & HistoryAdoption)

type RecordResult = { versioned: string[]; coalesced: string[]; unchanged: string[]; collisions: string[] }
type WorkerReply<T> = { ok: true; value: T } | { ok: false; error: string }

type VaultIdentity = { dev: number; ino: number }
export type OutlineHistoryWorkerData = { job: OutlineHistoryJob; vaultIdentity: VaultIdentity }

function runWorker<T>(workerPath: string | URL, workerData: OutlineHistoryWorkerData): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerPath, { workerData })
    worker.once('message', (reply: WorkerReply<T>) => {
      if (reply.ok) resolve(reply.value)
      else reject(new Error(reply.error))
    })
    worker.once('error', reject)
    worker.once('exit', code => reject(new Error(`Outline history worker exited without a reply (${code})`)))
  })
}

/** One ordered stream for version files, shared by saves, sealing, and ledger readers.
 *  Keep each turn independent of the editor so a routed write can still await its own save. */
export function createOutlineHistory(workerPath: string | URL) {
  let tail: Promise<void> = Promise.resolve()
  function enqueue<T>(work: () => Promise<T> | T): Promise<T> {
    const run = tail.then(work)
    tail = run.then(() => undefined, () => undefined)
    return run
  }
  function write<T>(job: OutlineHistoryJob): Promise<T> {
    // A registered root could be replaced while a write waits behind another one.
    const { dev, ino } = statSync(job.vaultRoot)
    return trackWrite('outline-history', enqueue(() => runWorker<T>(workerPath, { job, vaultIdentity: { dev, ino } })))
  }
  return {
    record: (job: HistoryRecord) => write<RecordResult>({ ...job, kind: 'record' }),
    seal: (job: HistorySeal) => write<{ sealed: string[] }>({ ...job, kind: 'seal' }),
    prepareAdoption: (job: HistoryAdoption) => write<string>({ ...job, kind: 'adopt' }),
    read: enqueue,
    track: <T>(operation: () => Promise<T>) => trackWrite('outline-history', operation()),
    // The editor disk write is tracked here too, so quit waits even if it
    // was requested after the outline landed but before its ledger was queued.
    flush: () => waitForWrites('outline-history'),
  }
}
