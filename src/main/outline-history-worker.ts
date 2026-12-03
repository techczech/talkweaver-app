import { statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parentPort, workerData } from 'node:worker_threads'
import { createProvenanceStore, originHintsFor } from './provenance-store.ts'
import type { OutlineHistoryWorkerData } from './outline-history.ts'

async function run({ job, vaultIdentity }: OutlineHistoryWorkerData): Promise<unknown> {
  const { compilerDir, vaultRoot, outlinePath, content, now } = job
  if (job.kind === 'adopt') {
    const propagation = await import(pathToFileURL(join(compilerDir, 'lib/14-slide-propagation.mjs')).href)
    requireSameVault()
    return propagation.prepareSlideAdoption(vaultRoot, outlinePath, content, job.id, job.versionMarkdown, now)
  }
  const ledger = await import(pathToFileURL(join(compilerDir, 'lib/13-slide-ledger.mjs')).href)
  requireSameVault()
  if (job.kind === 'seal') return ledger.sealOutline(vaultRoot, outlinePath, content, job.reason, { now })
  const { lineageHints, originHints, provenance } = job
  // Only the vault-safe origin goes to the ledger. Read the private store lazily, as in
  // the synchronous path: later saves with no new IDs never need it.
  const origins = provenance
    ? originHintsFor(provenance.vaultId, originHints, createProvenanceStore(provenance.file))
    : originHints
  return ledger.recordOutlineSave(vaultRoot, outlinePath, content, { now, lineageHints, originHints: origins })

  function requireSameVault() {
    const { dev, ino } = statSync(vaultRoot)
    if (dev !== vaultIdentity.dev || ino !== vaultIdentity.ino) throw new Error('The vault changed before recording outline history')
  }
}

if (!parentPort) throw new Error('Outline history requires a worker thread')
const port = parentPort
void run(workerData).then(
  value => port.postMessage({ ok: true, value }),
  error => port.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) })
)
