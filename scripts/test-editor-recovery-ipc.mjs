import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { createEditorJournal, editorTextHash } from '../src/main/editor-journal.ts'
import { createOutlineRecovery } from '../src/main/outline-recovery.ts'
import { registerTalkIpc } from '../src/main/talk-ipc.ts'
import { outlineIdentity } from '../src/main/outline-identity.ts'
import { readIpcRegistration } from './lib/read-ipc-registration.mjs'
import { stampMissingIds } from '../compiler/scripts/lib/12-outline-edit.mjs'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'tw-recovery-ipc-')))

try {
  const path = join(root, 'talk-outline.md')
  const journalDir = join(root, 'journal')
  const disk = '# Existing outline\n'
  const draft = disk + '\nfifty minutes of unsaved typing\n'
  const failedDraft = disk + '\nunsaved text from a refused write\n'
  let now = Date.now() + 1000
  let editorJournal = createEditorJournal(journalDir, () => now)
  let failCollisionCopy = false
  let collisionFailures = 0
  const openRecovery = () => createOutlineRecovery(join(root, 'recovery'), () => now, {
    preserveMoveCollision: async (target, copy) => {
      if (failCollisionCopy && copy.text === failedDraft) {
        collisionFailures++
        throw new Error('injected collision write failure')
      }
      await editorJournal.freeze(target, copy)
    },
  })
  let outlineRecovery = openRecovery()
  const editorJournalSources = new Map()
  const editor = { outlinePath: path, win: { isDestroyed: () => false } }
  const handlers = new Map()
  let saveDialog, choice
  let pendingChange = null
  const host = {
    ipcMain: { handle: (name, cb) => handlers.set(name, cb), on() {} },
    app: { getVersion: () => 'fixture' },
    getCompilerPath: () => resolve('compiler/scripts'),
    editorJournalSources, editorWindows: new Map([[1, editor]]),
    outlineDiskGuard: { owns: owner => owner === '1', track() {}, pendingFor: () => pendingChange },
    editorRevisions: { loaded() {} },
    outlineRefused: () => false,
    vaultRootFor: () => root,
    maybeOfferOutlineMigration: (_path, text) => text,
    dialog: { showSaveDialog: (_win, opts) => { saveDialog = opts; return choice ?? { filePath: opts.defaultPath } } },
  }
  const start = () => registerTalkIpc({ ...host, editorJournal, outlineRecovery })
  start()
  const invoke = (channel, ...args) => handlers.get('talk:' + channel)({ sender: { id: 1 } }, path, ...args)
  const load = () => invoke('read-outline', { forEditor: true, revision: 0 })
  const writeDraft = (text, dirty = true) => invoke('journal', text, { dirty, history: { value: text } })
  const diskIs = (text) => { writeFileSync(path, text); now += 1000 }
  const offer = () => invoke('outline-recovery')
  const ack = async (text, submitted = text) => {
    await editorJournal.acknowledge(path, text, submitted)
    const source = editorJournalSources.get(1)
    source.baseDiskHash = editorTextHash(text)
    source.acknowledgedSaveHash = editorTextHash(text)
  }
  const close = copy => invoke('outline-recovery-discard', copy.id)

  diskIs(disk)
  await load()
  assert.equal(editorJournalSources.get(1).loadedFile.root, root)
  assert.equal(editorJournalSources.get(1).loadedFile.key, outlineIdentity(path).key)
  assert.equal(await handlers.get('talk:journal')({ sender: { id: 2 } }, path, draft), false)
  assert.equal(await handlers.get('talk:journal')({ sender: { id: 1 } }, join(root, 'other.md'), draft), false)
  assert.equal(await writeDraft(disk, false), true)
  assert.deepEqual(await invoke('editor-history', disk), { value: disk })
  assert.equal(await offer(), null, 'clean history must not create an offer')
  assert.equal(await writeDraft(draft), true)
  assert.equal(await writeDraft(disk), true)
  await load()
  assert.equal(await offer(), null, 'undo back to the loaded bytes clears the mutable journal')
  const pendingWrite = writeDraft(draft)
  const pendingClean = writeDraft(disk, false)
  assert.deepEqual(await Promise.all([pendingWrite, pendingClean]), [true, true])
  assert.equal(await editorJournal.read(path), null, 'a clean IPC stays behind the write it retires')
  assert.deepEqual(await invoke('editor-history', disk), { value: disk })
  diskIs(disk + '\nChanged while editing\n')
  pendingChange = { kind: 'changed' }
  await writeDraft(draft)
  await writeDraft(disk, false)
  assert.equal((await offer())?.text, draft, 'returning to an old baseline during a known conflict keeps a frozen copy')
  assert.equal(await close(await offer()), true)
  pendingChange = null
  diskIs(disk)
  await writeDraft(draft)
  now += 10 // Keep the two fixtures distinct even after the journal advances its own clock.
  await outlineRecovery.save(path, failedDraft)

  // Reopen and render the offer. A non-modal bar allows the next keystroke and save.
  await load()
  const first = await offer()
  assert.equal(first?.text, draft)
  const edited = disk + '\nnew session line\n'
  await writeDraft(edited)
  diskIs(edited)
  await ack(edited)
  await outlineRecovery.clear(path)
  for (let i = 0; i < 20; i++) { now += 2000; await writeDraft(edited + i) }
  assert.equal((await offer())?.text, draft, 'typing and a good save must leave the original offer intact after rotation')
  assert.equal(first.canRestore, true)
  assert.equal((await offer()).canRestore, false, 'a newer saved file must restrict the old offer to copying')
  now += 14 * 86400000
  editorJournal = createEditorJournal(journalDir, () => now)
  await editorJournal.prune()
  start()
  await load()
  assert.equal((await offer())?.id, first.id, 'the offer must survive process restart and history expiry')
  assert.equal(await close(first), true)
  const refusedCopy = await offer()
  assert.equal(refusedCopy.text, failedDraft, 'the refused-save copy survives independently of the journal')
  assert.equal(refusedCopy.canRestore, false, 'a legacy copy has no trustworthy base')
  assert.deepEqual(await invoke('save-outline-copy', refusedCopy.text), { ok: true })
  assert.match(saveDialog.defaultPath, /talk-unsaved-.*\.md$/)
  assert.equal(dirname(saveDialog.defaultPath), root)
  assert.equal(readFileSync(saveDialog.defaultPath, 'utf8'), failedDraft)
  choice = { filePath: path }
  assert.deepEqual(await invoke('save-outline-copy', refusedCopy.text), { ok: false })
  assert.equal(readFileSync(path, 'utf8'), edited)
  assert.equal(await close(refusedCopy), true)
  const latest = await offer()
  assert.equal(latest.text, edited + '19', 'reopening also freezes the newer unsaved session')
  assert.equal(await close(latest), true)

  // A journal from an ordinary save can differ from the written bytes solely by a stamped ID.
  const unstamped = disk + '\n## A new slide\n\nBody\n'
  const stamped = stampMissingIds(unstamped).text
  diskIs(disk)
  await load()
  await writeDraft(unstamped)
  diskIs(stamped)
  await ack(stamped, unstamped)
  assert.equal(await editorJournal.read(path), null, 'the save acknowledges the exact submitted buffer even when it stamps IDs')
  // Simulate reopening with a record from the previous app version.
  await editorJournal.save({ outlinePath: path, baseDiskHash: editorTextHash(disk), appVersion: 'older' }, unstamped)
  await editorJournal.acknowledge(path, stamped)
  await load()
  assert.equal(await offer(), null, 'real compiler stamping to the exact on-disk bytes must not trigger an offer')

  diskIs(disk)
  await load()
  const external = disk + '\noutside edit\n'
  diskIs(external)
  await writeDraft(draft)
  await load()
  const externalOffer = await offer()
  assert.equal(externalOffer.text, draft)
  assert.equal(externalOffer.canRestore, false, 'a differing base hash disallows whole-buffer restore')
  assert.equal(readFileSync(path, 'utf8'), external)
  // Postmortem re-review: a short final burst is saved before the journal's next tick. The clean
  // editor's next journal send must clear the older entry, or the next open shows a false offer.
  for (let earlier = await offer(); earlier; earlier = await offer()) await close(earlier)
  diskIs(disk)
  await load()
  await writeDraft(disk + '\nth')
  diskIs(disk + '\nthe')
  await ack(disk + '\nthe')
  await writeDraft(disk + '\nthe', false)
  await load()
  assert.equal(await offer(), null, 'a clean editor clears a stale journal entry: no false offer after a normal session')
  diskIs(disk)
  await load()
  await writeDraft(draft)
  diskIs(external)
  await writeDraft(disk + '\nobserved before another disk edit\n', false)
  assert.equal(await editorJournal.read(path), null, 'an unverified clean report takes the mutable draft out of rotation')
  assert.equal((await offer())?.text, draft, 'an unverified clean report freezes the draft immediately')
  assert.equal(await close(await offer()), true)
  // A verified save is sufficient even while the vault is temporarily unavailable.
  await writeDraft(draft)
  const finalSave = draft + 'last saved keystrokes'
  diskIs(finalSave)
  await ack(finalSave)
  rmSync(path)
  await writeDraft(finalSave, false)
  assert.equal(await editorJournal.read(path), null)
  assert.equal(await offer(), null, 'the last acknowledged save covers a lagging journal even when disk cannot be read')
  diskIs(disk)
  await load()

  const olderOccupant = join(root, 'previous-outline.md')
  for (const sameStamp of [true, false]) {
    await outlineRecovery.save(path, draft)
    if (!sameStamp) now += 1000
    await outlineRecovery.save(olderOccupant, failedDraft)
    failCollisionCopy = true
    await outlineRecovery.rekey(olderOccupant, path)
    assert.equal((await outlineRecovery.read(olderOccupant))?.text, failedDraft, 'a failed freeze keeps the source draft')
    assert.equal((await outlineRecovery.read(path))?.text, draft, 'a failed freeze keeps the destination draft')
    failCollisionCopy = false
    await outlineRecovery.rekey(olderOccupant, path)
    assert.equal(await outlineRecovery.read(olderOccupant), null)
    assert.equal(await outlineRecovery.read(path), null)
    start()
    await load()
    const texts = []
    for (let copy = await offer(); copy; copy = await offer()) {
      assert.equal(copy.canRestore, false)
      texts.push(copy.text)
      assert.equal(await close(copy), true)
    }
    assert.deepEqual(texts.sort(), [draft, failedDraft].sort(), 'both refused buffers are offered after a move onto an occupied recovery key')
  }

  // A crash after freezing one input keeps the transaction, both originals and a stable
  // retry deadline. A new refusal or successful save at the old path cannot consume it.
  await outlineRecovery.save(path, draft)
  now += 1000
  await outlineRecovery.save(olderOccupant, failedDraft)
  failCollisionCopy = true
  await outlineRecovery.rekey(olderOccupant, path)
  editorJournal = createEditorJournal(journalDir, () => now)
  outlineRecovery = openRecovery()
  start()
  assert.equal(await outlineRecovery.collisionPending(path), true, 'the failure is still visible after restart')
  await load()
  assert.equal(await invoke('outline-recovery-pending'), true, 'opening the editor exposes the persistent retry state')
  const failuresAtRestart = collisionFailures
  await outlineRecovery.retryCollisions()
  assert.equal(collisionFailures, failuresAtRestart, 'restart must respect backoff')
  now += 1000
  await outlineRecovery.retryCollisions()
  assert.equal(collisionFailures, failuresAtRestart + 1)
  assert.equal(await outlineRecovery.collisionPending(path), true)
  failCollisionCopy = false
  now += 1000
  await outlineRecovery.retryCollisions()
  assert.equal(await outlineRecovery.collisionPending(path), true, 'the second failure doubles the delay')
  now += 1000
  await outlineRecovery.save(olderOccupant, 'new occupant, then saved')
  await outlineRecovery.clear(olderOccupant)
  await outlineRecovery.save(olderOccupant, 'new occupant, still unsaved')
  await outlineRecovery.retryCollisions()
  assert.equal(await outlineRecovery.collisionPending(path), false)
  assert.equal((await outlineRecovery.read(olderOccupant))?.text, 'new occupant, still unsaved',
    'retry only retires the files named in its durable receipt')
  await outlineRecovery.clear(olderOccupant)
  await load()
  const recoveredAfterRestart = []
  for (let copy = await offer(); copy; copy = await offer()) {
    recoveredAfterRestart.push(copy.text)
    assert.equal(await close(copy), true)
  }
  assert.deepEqual(recoveredAfterRestart.sort(), [draft, failedDraft].sort())

  // Use the real main claim transfer, vault handler and journal IPC. The fake realpath
  // models a case-insensitive vault even on a case-sensitive test volume.
  const category = join(root, 'category')
  const alias = join(root, 'CATEGORY', 'talk-outline.md')
  const physical = join(category, 'talk-outline.md')
  const destination = join(root, 'renamed-category')
  const moved = join(destination, 'talk-outline.md')
  mkdirSync(category)
  writeFileSync(physical, disk)
  editor.outlinePath = alias
  editorJournalSources.set(1, { outlinePath: alias, realPath: physical, baseDiskHash: editorTextHash(disk) })
  const event = { sender: { id: 1 } }
  const invokeAt = (channel, path, ...args) => handlers.get('talk:' + channel)(event, path, ...args)
  assert.equal(await invokeAt('journal', alias, draft), true, 'the current editor can journal under its case-variant claim')
  let lateJournal, earlyNewJournal
  const main = readFileSync(resolve('src/main/index.ts'), 'utf8')
  const transfer = main.indexOf('function transferMovedEditor(')
  const body = main.slice(transfer, main.indexOf('// Vault-relative path', transfer))
  runInNewContext(transformSync(body + '\n' + readIpcRegistration('vault:rename-folder'), { loader: 'ts' }).code, {
    ...host, console, pathSep: sep, existsSync, renameSync, readFileSync, outlineIdentity,
    canonicalOutlinePath: path => path === alias && existsSync(physical) ? physical : path,
    openTalks: { set() {} }, movedEditorReceipts: new Map(), galleryReservations: new Map(),
    establishedGalleryClaims: new Map(), galleryClaimEpochs: new Map(), galleryEpoch: 0,
    outlineDiskGuard: { forget() {}, release() {} },
    otherEditorUnder: () => false, reserveManagementMutation: () => () => {},
    writableRootOfVault: () => root, writableRootFor: () => root,
    renameFolderTargets: () => ({ ok: true, src: category, dest: destination }),
    invalidateVaultCaches() {}, vaultRel: () => 'renamed-category',
    outlineRecovery: { rekey: async (from, to, opts) => {
      lateJournal = await invokeAt('journal', alias, 'late old-path text')
      earlyNewJournal = await invokeAt('journal', moved, 'new-path text before load')
      await editorJournal.rekey(from, to, opts)
    } },
  })
  assert.equal(await handlers.get('vault:rename-folder')(event, 'category', 'renamed-category'), 'renamed-category')
  assert.equal(lateJournal, false, 'a pre-move case variant cannot journal again once the claim transfers')
  assert.equal(earlyNewJournal, false, 'the new path must load before it can journal')
  assert.equal(await invokeAt('read-outline', moved, { forEditor: true, revision: 0 }), disk)
  assert.equal((await invokeAt('outline-recovery', moved))?.text, draft)
  assert.equal(await invokeAt('journal', moved, 'new typing after load'), true)
  console.log('PASS main recovery IPC: admission, undo, immutable offers, stamp acknowledgement, base conflict and exclusive sibling copy')
} finally { rmSync(root, { recursive: true, force: true }) }
