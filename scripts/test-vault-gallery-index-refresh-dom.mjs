// A move made in the gallery refreshes the vault index behind the gallery's own catalogue reload, and that reload can
// arrive first and still show the talk at its old place. When an index refresh ends (its last talks batch), the
// gallery reads the catalogue again, so the moved talk shows where it now is without pressing Refresh.
// Proof it fails without the fix: VG_SRC=<another checkout>/src node scripts/test-vault-gallery-index-refresh-dom.mjs
import assert from 'node:assert/strict'
import { startHarness, DISK } from './lib/vault-gallery-repair-harness.mjs'
const h = await startHarness()
try {
  const s = await h.open(); await s.tree0(DISK); await s.enter(); await s.tree(/^Work \d/)
  await s.row('Alpha talk').waitFor()
  // The index now has Alpha in Archive; nothing in the gallery has asked for the catalogue since.
  await s.ctl("ctl.moveAlpha='Archive'")
  const before = await s.calls('c=>c.catalogue')
  await s.ctl("ctl.batch?.({vaultId:'a',batch:[],reset:true,done:false})"); await s.settle()
  assert.equal(await s.calls('c=>c.catalogue'), before, 'a batch in the middle of a refresh does not re-read the catalogue')
  await s.ctl("ctl.batch?.({vaultId:'a',batch:[],reset:false,done:true})"); await s.settle()
  assert.equal(await s.calls('c=>c.catalogue'), before + 1, 'the end of an index refresh re-reads the catalogue')
  await s.row('Alpha talk').waitFor({ state: 'detached', timeout: 2000 })
  await s.tree(/^Archive \d/); await s.row('Alpha talk').waitFor({ timeout: 2000 })
  assert.deepEqual(s.errors, []); await s.close()
  console.log('PASS the gallery reads the catalogue again when a vault index refresh ends: a moved talk shows at its new place')
} finally { await h.close() }
