import assert from 'node:assert/strict'
import ts from 'typescript'
import { functionBody, readMainSource } from './lib/read-source.mjs'

const src = readMainSource()
const names = ['writeOutlineFromEditor', 'attemptEditorOutlineSave', 'captureEditorSaveRecovery']
const code = ts.transpileModule(names.filter(name => src.includes(`function ${name}(`))
  .map(name => functionBody(src, name)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }
}).outputText

const outline = '/fixture/talk/talk-outline.md'
const sender = { id: 1, isDestroyed: () => false }
const editor = { outlinePath: outline, win: { isDestroyed: () => false } }
const text = '# Buffer still in the editor\n'
const cases = [
  { name: 'ownership', expected: 'ownership', revoked: true },
  { name: 'outside-vault', expected: 'outside-vault', outside: true },
  { name: 'ordinary editor with unavailable vault', expected: 'ownership-unavailable', unavailable: true },
  { name: 'layout-repair', expected: 'layout-repair', repair: {} },
  { name: 'empty-over-nonempty', expected: 'empty-over-nonempty', empty: true, content: '\n' },
  { name: 'ordinary writer failure', expected: false },
  { name: 'thrown error', throws: true },
  { name: 'successful writer with stuck recovery operations', saved: true },
  { name: 'loaded editor after a vault change', outside: true, loaded: true, saved: true },
]
const missing = []
for (const test of cases) {
  const copies = []
  const queuedRecovery = []
  const checkedRoots = []
  const stuck = new Promise(() => {})
  const env = {
    renewEstablishedGalleryClaims() {},
    galleryEpoch: 0,
    editorWindows: new Map([[sender.id, editor]]),
    retiredMovePaths: new Map(),
    movedEditorReceipts: new Map(),
    establishedGalleryClaims: new Map(test.unavailable ? [] : [[sender.id, { revoked: !!test.revoked }]]),
    galleryReservations: new Map(),
    galleryClaimEpochs: new Map([[sender.id, 0]]),
    outlineIdentity: p => ({ key: p }),
    otherEditorHolding: () => null,
    vaultRootFor: () => { if (test.throws) throw Error('injected read failure'); return test.unavailable ? undefined : '/fixture' },
    vaultRegistry: { resolve: () => ({ vault: { open: true, id: 'fixture' } }) },
    vaultAvailability: { isUnavailable: () => !!test.unavailable },
    checkVaultAvailability: async () => false,
    loadedEditorRoot: () => test.loaded ? '/loaded' : undefined,
    outlineSaveRefusal: root => {
      checkedRoots.push(root)
      return (test.outside || test.unavailable) && root !== '/loaded' ? { ok: false, refused: 'outside-vault' } : null
    },
    planCompetingLayoutRepair: () => ({ ok: false, error: 'bad repair' }),
    isStructurallyEmptyOutline: () => !!test.empty,
    readFileSync: () => '# Current outline',
    readFileAsync: async () => '# Current outline',
    emptyOverNonemptyMessage: () => 'empty save refused',
    getCompilerPath: () => null,
    writeTalkOutline: async (_path, _text, _origin, { authorize }) => {
      authorize()
      return test.saved ? { ok: true, text } : { ok: false }
    },
    outlineDiskGuard: { tracks: () => false, pending: () => null },
    canonicalOutlinePath: p => p,
    lastUnsavedText: new Map(),
    editorJournalSources: new Map(),
    editorJournal: { acknowledge: (...args) => { queuedRecovery.push(['acknowledge', ...args]); return stuck } },
    outlineRecovery: {
      save: async (...copy) => copies.push(copy),
      clear: (...args) => { queuedRecovery.push(['clear', ...args]); return stuck },
    },
    notifyPathwaysChanged() {},
    sharedTalks: () => ({ noteSaved() {} }),
    noteAppEdit() {},
    refreshLivePageSavedViews() {},
    ledgerRecord: async () => [],
  }
  const save = Function(...Object.keys(env), code + '\nreturn writeOutlineFromEditor')(...Object.values(env))
  if (test.saved) {
    const result = await Promise.race([
      save({ sender }, outline, text),
      new Promise(resolve => setImmediate(() => resolve('still waiting for recovery'))),
    ])
    assert.deepEqual(queuedRecovery, [['acknowledge', outline, text, text], ['clear', outline]])
    assert.deepEqual(result, { ok: true, collisions: [] }, 'durable outline save replies while recovery operations are stuck')
    assert.deepEqual(checkedRoots, test.loaded ? ['/fixture', '/loaded'] : ['/fixture'],
      'checks the current vault once and checks a different root only for the retained-file fallback')
    assert.deepEqual(copies, [])
    continue
  }
  if (test.throws) await assert.rejects(save({ sender }, outline, text), /injected read failure/)
  else {
    const result = await save({ sender }, outline, test.content ?? text, undefined, undefined, undefined, test.repair)
    assert.equal(result === false ? false : result.refused, test.expected, test.name)
  }
  if (copies.length === 0) missing.push(test.name)
  else assert.deepEqual(copies, [[outline, test.content ?? text]], test.name)
}
assert.deepEqual(missing, [], 'Every failed or refused save preserves the editor payload')
console.log('PASS all editor save failures preserve the submitted text')
