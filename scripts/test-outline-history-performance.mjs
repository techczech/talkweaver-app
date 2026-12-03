import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { recordOutlineSave, sealOutline, STORE_DIR } from '../compiler/scripts/lib/13-slide-ledger.mjs'
import { createQuitSequence } from '../src/main/quit-sequence.ts'

const inlineControl = process.argv.includes('--inline-control')
const compilerDir = fileURLToPath(new URL('../compiler/scripts/', import.meta.url))
const worker = new URL('../src/main/outline-history-worker.ts', import.meta.url)
const history = inlineControl ? {
  async record({ vaultRoot, outlinePath, content, now, originHints, lineageHints }) {
    return recordOutlineSave(vaultRoot, outlinePath, content, { now, originHints, lineageHints })
  },
  async seal({ vaultRoot, outlinePath, content, now, reason }) {
    return sealOutline(vaultRoot, outlinePath, content, reason, { now })
  },
  async flush() {},
  track: operation => operation(),
} : (await import('../src/main/outline-history.ts')).createOutlineHistory(worker)

const root = mkdtempSync(join(tmpdir(), 'tw-outline-history-'))
console.log('Synthetic outline history fixtures:', root)
const makeTalk = (name, slides) => {
  const vaultRoot = join(root, name)
  const outlinePath = join(vaultRoot, 'sample', 'sample-outline.md')
  const content = '---\ntitle: Synthetic outline\noutline_version: 2\n---\n\n' +
    Array.from({ length: slides }, (_, i) => '### Fixture ' + i + '\n\n{id=slide-' + i + '}\n\n- A list point\n\n').join('')
  mkdirSync(dirname(outlinePath), { recursive: true })
  writeFileSync(outlinePath, content)
  return { compilerDir, vaultRoot, outlinePath, content }
}
const tree = (dir, here = dir) => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const path = join(dir, entry.name)
  return entry.isDirectory() ? tree(path, here) : [[path.slice(here.length + 1), readFileSync(path, 'utf8')]]
}).sort(([a], [b]) => a.localeCompare(b))

async function measure(record, name) {
  let last = performance.now()
  let maxGap = 0
  const sample = () => {
    const now = performance.now()
    maxGap = Math.max(maxGap, now - last)
    last = now
  }
  const timer = setInterval(sample, 5)
  const start = performance.now()
  let yielded = false
  const tick = nextTurn().then(() => { yielded = true })
  try { return await record() } finally {
    sample()
    clearInterval(timer)
    const elapsed = performance.now() - start
    console.log(name, { wallMs: Math.round(elapsed), mainMaxGapMs: Math.round(maxGap) })
    assert.ok(maxGap < 100, name + ' must keep the main event loop responsive, got ' + Math.round(maxGap) + ' ms')
    assert.ok(yielded, name + ' must let queued main work run while history is being recorded')
    await tick
  }
}

const first = makeTalk('worker', 133)
const baseline = makeTalk('synchronous', 133)
const now = Date.UTC(2026, 10, 15)
const originHints = new Map([['slide-0', { vault_id: 'source', vault_name: 'Source', slide_id: 'original' }]])
const lineageHints = new Map([['slide-0', 'previous']])
const args = { now, originHints, lineageHints }
const initial = await measure(() => history.record({ ...first, ...args }), '133 slides, first save')
assert.equal(initial.versioned.length, 133)
assert.deepEqual(initial, recordOutlineSave(baseline.vaultRoot, baseline.outlinePath, baseline.content, args))

const later = first.content.replace('- A list point', '- The revised list point')
const laterArgs = { now: now + 1000 }
const subsequent = await measure(() => history.record({ ...first, content: later, ...laterArgs }), '133 slides, one-slide autosave')
assert.deepEqual(subsequent, recordOutlineSave(baseline.vaultRoot, baseline.outlinePath, later, laterArgs))

// Native will-quit is allowed to replay only after the pending seal and save
// finish. A sealed head prevents the very next save from coalescing over it.
const app = new EventEmitter()
let resolveQuit
const quitFinished = new Promise(resolve => { resolveQuit = resolve })
app.quit = () => {
  const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
  app.emit('will-quit', event)
  if (!event.defaultPrevented) resolveQuit()
}
const quit = createQuitSequence(app, (_, error) => { throw error }, () => () => {})
quit.add({ name: 'Flush outline history', stage: 'will-quit', timeoutMs: 10_000, run: history.flush })
const reason = 'present'
const final = later.replace('- The revised list point', '- The immediately saved text')
const sealArgs = { reason, now: now + 2000 }
const finalArgs = { now: now + 3000 }
const seal = history.seal({ ...first, content: later, ...sealArgs })
const last = history.track(async () => {
  await seal
  await nextTurn()
  return history.record({ ...first, content: final, ...finalArgs })
})
app.quit()
await quitFinished
sealOutline(baseline.vaultRoot, baseline.outlinePath, later, reason, sealArgs)
recordOutlineSave(baseline.vaultRoot, baseline.outlinePath, final, finalArgs)
assert.deepEqual(tree(join(first.vaultRoot, STORE_DIR)), tree(join(baseline.vaultRoot, STORE_DIR)),
  'after quit, history paths and bytes match the original ledger engine for ' + basename(first.outlinePath))
await Promise.all([seal, last])
