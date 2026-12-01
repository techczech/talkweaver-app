// Postmortem 28 Nov 2026 (data loss in the AUČCJ talk): one slow "is the vault folder answering?"
// check (vault-availability.ts, 1.5 s timeout) during one autosave revoked the window's gallery claim
// for good. Every later save was refused as 'ownership' before the recovery copy, with only an 8 s
// toast, for 50 minutes of typing. A folder that answers again must let the next save through.
import { readMainSource } from './lib/read-source.mjs'
import assert from 'node:assert/strict'
import ts from 'typescript'
const src = readMainSource()
const start = src.indexOf('function renewEstablishedGalleryClaims()')
const renew = src.slice(start, start + src.slice(start).indexOf('\n}\n') + 2)
const pre = src.split(/^async function attemptEditorOutlineSave\([^\n]*\) \{\n/m)[1].split('  const vaultRoot = vaultRootFor(outlinePath)')[0]
const code = ts.transpileModule(renew + '\n' + pre + '\nreturn {ok:true,authorize,advance:n=>galleryEpoch=n};', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
const claims = new Map([[1, { vaultId: 'A', root: 'root-A', path: 'talk-A', dev: 1, ino: 2, revoked: false }]])
const epochs = new Map([[1, 0]]), reservations = new Map()
const windows = new Map([[1, { win: { isDestroyed: () => false }, outlinePath: 'talk-A' }]])
let unavailable = false
let registered = true
let loaded = false
let rootInode = 2
const env = {
  retiredMovePaths: new Map(), movedEditorReceipts: new Map(), establishedGalleryClaims: claims, galleryClaimEpochs: epochs,
  galleryReservations: reservations, editorWindows: windows, vaultRegistry: { get: () => registered ? { open: true, root: 'root-A' } : null },
  loadedEditorRoot: () => loaded ? 'root-A' : undefined,
  checkVaultAvailability: async () => false,
  vaultAvailability: { isUnavailable: () => unavailable }, realpathSync: () => 'root-A', statSync: () => ({ dev: 1, ino: rootInode }),
  otherEditorHolding: () => null, outlineIdentity: (p) => ({ key: p }),
}
const save = (epoch = 0) => Function('_event', 'outlinePath', 'galleryEpoch', ...Object.keys(env), code)({ sender: { id: 1, isDestroyed: () => false } }, 'talk-A', epoch, ...Object.values(env))
assert.equal(save().ok, true, 'a save with the folder answering goes through')
unavailable = true
const refused = save()
assert.equal(refused.ok, false, 'while the folder is not answering, the save is held back')
assert.equal(refused.refused, 'ownership-unavailable')
assert.equal(claims.get(1).revoked, false, 'a timeout is not revocation')
assert.equal(save(1).refused, 'ownership-unavailable', 'registry churn during the outage stays transient')
unavailable = false
for (let i = 0; i < 5; i++) assert.equal(save(2).ok, true, `save ${i + 1} after the folder answers again must go through (28 Nov 2026 data loss)`)
const queued = save(2)
queued.advance(3)
assert.throws(queued.authorize, /temporarily unavailable/, 'registry churn holds back an already-started write')
assert.equal(save(3).ok, true, 'the next save can renew against the current epoch')
console.log('PASS a transient folder timeout does not stop later saves')
registered = false
loaded = true
assert.equal(save(4).ok, true, 'settings churn preserves ownership for the exact file already loaded')
rootInode++
assert.equal(save(4).refused, 'ownership', 'a replaced vault root still revokes a gallery claim')
