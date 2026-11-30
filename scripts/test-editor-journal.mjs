import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { createOutlineRecovery, recoveryPathHash } from '../src/main/outline-recovery.ts'
import { createEditorJournal, editorTextHash, recoveryTalkIdentity } from '../src/main/editor-journal.ts'
import { stageTextAtomicAsync } from '../src/main/atomic-file.ts'

const fixture = mkdtempSync(join(tmpdir(), 'tw-journal-'))
try {
  const dir = join(fixture, 'journal')
  const outlinePath = join(fixture, 'talk-outline.md')
  const disk = '# Existing outline\n'
  writeFileSync(outlinePath, disk)
  const input = { outlinePath, baseDiskHash: 'a'.repeat(64), appVersion: '0.50' }
  let now = Date.now()
  const store = createEditorJournal(dir, () => now)
  const first = 'Unacknowledged editor text'
  try {
    await store.save(input, first)
    throw new Error('Injected outline writer failure')
  } catch (error) { assert.match(error.message, /Injected outline writer failure/) }
  assert.equal(readFileSync(outlinePath, 'utf8'), disk)
  assert.deepEqual((await createEditorJournal(dir).read(outlinePath)), { text: first, savedAt: now })
  assert.equal((await store.read(outlinePath, now)), null, 'journal must be newer than the loaded file')
  assert.equal((await store.read(outlinePath, now - 1))?.text, first)
  const current = readdirSync(dir).find(file => file.endsWith('.md'))
  assert.ok(current?.startsWith('talk-'))
  const note = JSON.parse(readFileSync(join(dir, current.replace(/\.md$/, '.json')), 'utf8'))
  for (const [key, value] of Object.entries(input)) assert.equal(note[key], value, key)
  assert.equal(note.savedAt, now)
  assert.equal(readFileSync(join(dir, current), 'utf8'), first)
  now++
  await store.save(input, 'Later keystroke')
  await store.acknowledge(outlinePath, first)
  assert.equal((await store.read(outlinePath))?.text, 'Later keystroke', 'an old save must keep a newer draft')
  assert.equal((await store.read(outlinePath, now + 1, editorTextHash(first)))?.text, 'Later keystroke',
    'the mtime of the acknowledged earlier write does not hide later keystrokes')
  assert.equal((await store.read(outlinePath, now + 1, editorTextHash('external edit'))), null)
  await store.acknowledge(outlinePath, 'Later keystroke')
  assert.equal((await store.read(outlinePath)), null)
  assert.equal(existsSync(join(dir, current)), false)

  if (process.platform !== 'win32') {
    // An unexpected link at the atomic destination cannot be followed or overwritten.
    symlinkSync(outlinePath, join(dir, current))
    await assert.rejects(store.save(input, 'Must never write the outline'), /symlink-refused/)
    assert.equal(readFileSync(outlinePath, 'utf8'), disk)
    assert.equal(readdirSync(dir).some(file => file.endsWith('.tmp')), false)
    rmSync(join(dir, current))
  }
  const archived = () => readdirSync(join(dir, 'versions', current.replace(/\.md$/, '')))
  assert.equal(archived().length, 2, 'acknowledging the current entry keeps the history')
  for (let i = 0; i < 25; i++) {
    now++
    await store.save(input, String(i))
  }
  assert.equal(archived().length, 20, 'rapid edits retain only the newest 20 versions in this hour')
  assert.equal((await store.read(outlinePath))?.text, '24')
  now += 30 * 24 * 60 * 60_000 + 60_000
  await store.prune()
  assert.equal(archived().length, 20, 'old history over the count limit is pruned')
  assert.equal((await store.read(outlinePath))?.text, '24', 'the current unsaved draft survives history pruning')
  await store.discard(outlinePath)
  assert.equal((await store.read(outlinePath)), null)
  console.log('PASS local editor journal, independent of a failed outline write, compare-and-clear, retention')

  // Postmortem re-review: the app's own rename or move must carry drafts and offers with the talk.
  const renamed = join(fixture, 'renamed', 'talk-outline.md')
  await store.save(input, 'hung-save draft')
  await store.saveUndo(outlinePath, 'hung-save draft', { value: 1 })
  await store.freeze(outlinePath, { text: 'offered before rename', savedAt: now }, input.baseDiskHash)
  await store.rekey(outlinePath, renamed)
  assert.equal((await store.read(outlinePath)), null, 'nothing is left under the old path')
  assert.equal((await store.read(renamed))?.text, 'hung-save draft', 'the current draft follows a rename')
  assert.deepEqual((await store.readUndo(renamed, 'hung-save draft')), { value: 1 }, 'undo history follows a rename')
  assert.equal((await store.offered(outlinePath, input.baseDiskHash)), null)
  assert.equal((await store.offered(renamed, input.baseDiskHash))?.text, 'offered before rename', 'a frozen offer follows a rename')
  const moved = join(fixture, 'elsewhere', 'renamed', 'talk-outline.md')
  await store.rekey(join(fixture, 'renamed'), join(fixture, 'elsewhere', 'renamed'), { under: true })
  assert.equal((await store.read(moved))?.text, 'hung-save draft', 'a folder move carries the draft')
  assert.equal((await store.offered(moved, input.baseDiskHash))?.text, 'offered before rename', 'a folder move carries the offer')
  await store.save({ ...input, outlinePath: renamed }, 'a newer draft already at the destination')
  await store.rekey(moved, renamed)
  assert.equal((await store.read(renamed))?.text, 'a newer draft already at the destination', 'a rekey never overwrites the destination draft')
  const offers = []
  for (let o = await store.offered(renamed, input.baseDiskHash); o; o = await store.offered(renamed, input.baseDiskHash)) {
    offers.push(o.text)
    await store.dismissOffer(renamed, o.id)
  }
  assert.ok(offers.includes('hung-save draft'), 'the displaced draft is kept as an offer at the destination')
  assert.ok(offers.includes('offered before rename'), 'the earlier offer is still there')
  const interrupted = join(fixture, 'interrupted-outline.md')
  const interruptedTarget = join(fixture, 'new-interrupted-outline.md')
  await store.save({ ...input, outlinePath: interrupted }, 'text that the old note describes')
  const interruptedFile = readdirSync(dir).find(file => /^interrupted-.*[.]md$/.test(file))
  writeFileSync(join(dir, interruptedFile), 'draft written before its note')
  await store.rekey(interrupted, interruptedTarget)
  await store.freezeCurrent(interruptedTarget, () => false)
  const unverified = (await store.offered(interruptedTarget, input.baseDiskHash))
  assert.equal(unverified?.text, 'draft written before its note')
  assert.equal(unverified.canRestore, false, 'a stale note must never grant Restore after rekey')
  assert.equal(unverified.baseDiskHash, undefined)
  console.log('PASS editor journal drafts, undo and offers follow the app\'s own rename and folder move')
} finally { rmSync(fixture, { recursive: true, force: true }) }

const keyOf = path => `${basename(path, '-outline.md')}-${recoveryPathHash(path)}`
const offerFolder = (dir, path) => join(dir, 'offered', keyOf(path))
const baseHash = editorTextHash('loaded text')

function testMove(name, run) {
  test(name, async () => {
    const root = mkdtempSync(join(tmpdir(), 'tw-journal-move-'))
    try {
      const dir = join(root, 'journal')
      await run({
        dir, store: createEditorJournal(dir),
        from: join(root, 'old', 'talk-outline.md'),
        to: join(root, 'moved', 'talk-outline.md'),
        later: join(root, 'later', 'talk-outline.md'),
      })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
}

testMove('standalone undo follows a category move and preserves destination history by document hash', async ({dir, store, from, to, later}) => {
  await store.saveUndo(from, 'same talk bytes', { moved: true })
  await store.saveUndo(to, 'another saved document', { destination: true })
  await store.rekey(dirname(from), dirname(to), { under: true })
  assert.deepEqual((await store.readUndo(to, 'same talk bytes')), { moved: true })
  assert.deepEqual((await store.readUndo(to, 'another saved document')), { destination: true })
  assert.equal((await store.readUndo(to, 'unrelated')), null)
  assert.equal((await store.readUndo(from, 'same talk bytes')), null)
  await store.rekey(dirname(to), dirname(later), { under: true })
  assert.deepEqual((await createEditorJournal(dir).readUndo(later, 'same talk bytes')), { moved: true })
  assert.deepEqual((await createEditorJournal(dir).readUndo(later, 'another saved document')), { destination: true })
})

testMove('an interrupted offer rekey writes its destination owner first and resumes on the next move', async ({dir, store, from, to, later}) => {
  await store.freeze(from, { text: 'first draft', savedAt: 1 }, baseHash)
  await store.freeze(from, { text: 'second draft', savedAt: 2 }, baseHash)
  await store.freeze(from, { text: 'third draft', savedAt: 3 }, baseHash)
  const second = readdirSync(offerFolder(dir, from)).find(file => file.startsWith('2-'))
  const blocked = join(offerFolder(dir, to), second)
  mkdirSync(blocked, { recursive: true })
  try { await store.rekey(dirname(from), dirname(to), { under: true }) } catch { /* injected filesystem failure */ }
  assert.equal(JSON.parse(readFileSync(join(offerFolder(dir, to), 'owner.json'), 'utf8')).outlinePath, to)
  assert.equal((await store.offered(to, baseHash))?.text, 'first draft')
  assert.equal((await store.offered(to, baseHash, second.slice(0, -5)))?.text, 'second draft', 'the pending receipt exposes the source offer')
  assert.ok(readdirSync(offerFolder(dir, to)).some(file => file.startsWith('3-')), 'the next offer moves even when one is blocked')
  await store.save({ outlinePath: from, baseDiskHash: baseHash, appVersion: 'test' }, 'new occupant after the move')
  rmSync(blocked, { recursive: true })
  const reopened = createEditorJournal(dir)
  await reopened.rekey(dirname(to), dirname(later), { under: true })
  const first = (await reopened.offered(later, baseHash))
  assert.equal(first?.text, 'first draft')
  assert.equal((await reopened.dismissOffer(later, first.id)), true)
  assert.equal((await reopened.offered(later, baseHash))?.text, 'second draft', 'the later move carries the remainder too')
  assert.equal((await reopened.read(from))?.text, 'new occupant after the move', 'retry touches only the unfinished move steps')
  assert.equal((await reopened.offered(from, baseHash)), null)
  assert.equal((await reopened.offered(to, baseHash)), null)
})

testMove('reusing a path cannot read or dismiss a moved talk’s pending offer', async ({dir, store, from, to, later}) => {
  await store.freeze(from, { text: 'first talk', savedAt: 1 }, baseHash)
  const file = readdirSync(offerFolder(dir, from)).find(name => name.startsWith('1-'))
  const blocked = join(offerFolder(dir, to), file)
  mkdirSync(blocked, { recursive: true })
  await assert.rejects(store.rekey(from, to))
  const reopened = createEditorJournal(dir)
  assert.equal(await reopened.offered(from, baseHash), null, 'a new occupant never sees the old talk’s offer')
  assert.equal(await reopened.dismissOffer(from, file.slice(0, -5)), false)
  await reopened.freeze(from, { text: 'second talk', savedAt: 2 }, baseHash)
  assert.equal((await reopened.offered(from, baseHash))?.text, 'second talk')
  assert.equal((await reopened.offered(to, baseHash))?.text, 'first talk')
  assert.equal(await reopened.offered(to, baseHash, (await reopened.offered(from, baseHash)).id), null)
  await assert.rejects(reopened.rekey(from, later))
  rmSync(blocked, { recursive: true })
  await createEditorJournal(dir).resumeMoves()
  assert.equal((await reopened.offered(to, baseHash))?.text, 'first talk')
  assert.equal((await reopened.offered(later, baseHash))?.text, 'second talk')
})

testMove('a recreated folder offers its earlier current and frozen drafts as copy-only', async ({dir, store, from, to}) => {
  mkdirSync(dirname(from))
  writeFileSync(from, 'disk bytes')
  const oldId = await recoveryTalkIdentity(from)
  await store.freeze(from, { text: 'earlier frozen text', savedAt: 1 }, baseHash, oldId)
  const oldBucket = join(dir, 'offered', oldId)
  const anchor = readdirSync(oldBucket).find(name => name.endsWith('.path.json'))
  rmSync(join(oldBucket, anchor)) // A record written before path sidecars existed.
  await store.save({ outlinePath: from, baseDiskHash: baseHash, appVersion: 'test', talkId: oldId }, 'current unsaved text')
  renameSync(dirname(from), dirname(to))
  mkdirSync(dirname(from))
  writeFileSync(from, 'disk bytes')
  const newId = await recoveryTalkIdentity(from)
  assert.ok(oldId && newId && oldId !== newId)
  const restarted = createEditorJournal(dir)
  await restarted.freezeCurrent(from, () => false, newId)
  assert.equal(await restarted.read(from), null)
  const offers = []
  for (let offer = await restarted.offered(from, baseHash, undefined, newId); offer;
       offer = await restarted.offered(from, baseHash, undefined, newId)) {
    assert.equal(offer.canRestore, false)
    offers.push(offer.text)
    assert.equal(await restarted.dismissOffer(from, offer.id, newId), true)
  }
  assert.deepEqual(offers, ['earlier frozen text', 'current unsaved text'])
})

testMove('a move to a different folder identity carries current and frozen drafts as copy-only', async ({dir, store, from, to}) => {
  mkdirSync(dirname(from))
  mkdirSync(dirname(to))
  writeFileSync(from, 'disk bytes')
  writeFileSync(to, 'same disk bytes, different folder')
  const fromId = await recoveryTalkIdentity(from)
  const toId = await recoveryTalkIdentity(to)
  assert.ok(fromId && toId && fromId !== toId)
  await store.freeze(from, { text: 'frozen before cross-volume move', savedAt: 1 }, baseHash, fromId)
  await store.save({ outlinePath: from, baseDiskHash: baseHash, appVersion: 'test', talkId: fromId }, 'current before cross-volume move')
  const restarted = createEditorJournal(dir, Date.now, recoveryTalkIdentity)
  await restarted.rekey(dirname(from), dirname(to), { under: true })
  assert.equal(await restarted.read(from), null)
  assert.equal(await restarted.offered(from, baseHash, undefined, fromId), null)
  const offers = []
  for (let offer = await restarted.offered(to, baseHash, undefined, toId); offer;
       offer = await restarted.offered(to, baseHash, undefined, toId)) {
    assert.equal(offer.canRestore, false)
    offers.push(offer.text)
    assert.equal(await restarted.dismissOffer(to, offer.id, toId), true)
  }
  assert.deepEqual(offers, ['frozen before cross-volume move', 'current before cross-volume move'])
})

testMove('the same talk folder owns its offers after rename and restart', async ({dir, store, from, to}) => {
  mkdirSync(dirname(from))
  writeFileSync(from, 'disk bytes')
  const talkId = await recoveryTalkIdentity(from)
  assert.ok(talkId)
  await store.freeze(from, { text: 'draft for the original talk', savedAt: 1 }, baseHash, talkId)
  renameSync(dirname(from), dirname(to))
  await createEditorJournal(dir, Date.now, recoveryTalkIdentity).rekey(from, to)
  mkdirSync(dirname(from))
  writeFileSync(from, 'disk bytes') // Even equivalent on-disk text cannot authorise the offer.
  const newTalkId = await recoveryTalkIdentity(from)
  assert.ok(newTalkId)
  assert.notEqual(newTalkId, talkId)
  assert.equal(await recoveryTalkIdentity(to), talkId)
  const reopened = createEditorJournal(dir)
  assert.equal(await reopened.offered(from, baseHash, undefined, newTalkId), null)
  assert.equal((await reopened.offered(to, baseHash, undefined, talkId))?.text, 'draft for the original talk')
})

testMove('a legacy offer awaiting migration is scoped to the moved folder identity', async ({dir, store, from, to, later}) => {
  mkdirSync(dirname(from))
  writeFileSync(from, 'disk bytes')
  await store.freeze(from, { text: 'legacy draft', savedAt: 1 }, baseHash)
  const offer = await store.offered(from, baseHash)
  const talkId = await recoveryTalkIdentity(from)
  assert.ok(talkId)
  renameSync(dirname(from), dirname(to))
  const blocked = join(dir, 'offered', talkId, offer.id + '.json')
  mkdirSync(blocked, { recursive: true })
  const appStore = createEditorJournal(dir, Date.now, recoveryTalkIdentity)
  await assert.rejects(appStore.rekey(from, to))
  renameSync(dirname(to), dirname(later))
  mkdirSync(dirname(to))
  writeFileSync(to, 'new talk')
  const newTalkId = await recoveryTalkIdentity(to)
  const reopened = createEditorJournal(dir, Date.now, recoveryTalkIdentity)
  assert.equal(await reopened.offered(to, baseHash, undefined, newTalkId), null)
  assert.equal(await reopened.dismissOffer(to, offer.id, newTalkId), false)
  assert.equal((await reopened.offered(later, baseHash, undefined, talkId))?.text, 'legacy draft')
  rmSync(blocked, { recursive: true })
  await reopened.resumeMoves()
  assert.equal((await reopened.offered(later, baseHash, undefined, talkId))?.text, 'legacy draft')
})

testMove('category rekey discovers ownerless offers and Markdown with no note', async ({dir, store, from, to}) => {
  mkdirSync(dirname(to), { recursive: true })
  writeFileSync(to, 'disk bytes in the moved folder')
  await store.freeze(from, { text: 'legacy offer from before owner metadata', savedAt: 1 }, baseHash)
  const oldFolder = offerFolder(dir, from)
  rmSync(join(oldFolder, 'owner.json'))
  const oldOffer = readdirSync(oldFolder)[0]
  writeFileSync(join(oldFolder, oldOffer), JSON.stringify({ text: 'legacy offer from before owner metadata', savedAt: 1, baseDiskHash: baseHash }))
  writeFileSync(join(dir, keyOf(from) + '.md'), 'first journal write before its note')
  await store.rekey(dirname(from), dirname(to), { under: true })
  const legacy = (await store.offered(to, baseHash))
  assert.equal(legacy?.text, 'legacy offer from before owner metadata')
  assert.equal((await store.dismissOffer(to, legacy.id)), true)
  const markdown = (await store.offered(to, baseHash))
  assert.equal(markdown?.text, 'first journal write before its note')
  assert.equal(markdown.canRestore, false)
  assert.equal((await store.offered(from, baseHash)), null)
})

testMove('offer payloads can identify a folder whose owner note went missing', async ({dir, store, from, to}) => {
  await store.freeze(from, { text: 'offer with its own path', savedAt: 1 }, baseHash)
  rmSync(join(offerFolder(dir, from), 'owner.json'))
  await store.rekey(dirname(from), dirname(to), { under: true })
  assert.equal((await store.offered(to, baseHash))?.text, 'offer with its own path')
})

testMove('archived journal versions follow a move even when the current entry was acknowledged', async ({dir, store, from, to}) => {
  await store.save({ outlinePath: from, baseDiskHash: baseHash, appVersion: 'test' }, 'archived draft')
  await store.acknowledge(from, 'archived draft')
  await store.rekey(dirname(from), dirname(to), { under: true })
  const folder = join(dir, 'versions', keyOf(to))
  const version = JSON.parse(readFileSync(join(folder, readdirSync(folder)[0]), 'utf8'))
  assert.equal(version.text, 'archived draft')
  assert.equal(version.outlinePath, to)
  assert.deepEqual(readdirSync(join(dir, 'versions', keyOf(from))), [])
})

testMove('a receipt blocked on one offer does not stop an unrelated move', async ({dir, store, from, to, later}) => {
  await store.freeze(from, { text: 'stuck offer', savedAt: 1 }, baseHash)
  const offer = readdirSync(offerFolder(dir, from)).find(file => file.startsWith('1-'))
  mkdirSync(join(offerFolder(dir, to), offer), { recursive: true })
  await assert.rejects(store.rekey(from, to))

  const other = join(dirname(from), 'other-outline.md')
  const otherDestination = join(dirname(later), 'other-outline.md')
  await store.save({ outlinePath: other, baseDiskHash: baseHash, appVersion: 'test' }, 'independent draft')
  await store.rekey(other, otherDestination).catch(() => undefined)
  assert.equal((await store.read(otherDestination))?.text, 'independent draft')
  assert.equal(await store.read(other), null)
  assert.equal((await store.offered(to, baseHash))?.text, 'stuck offer')
  const pending = readdirSync(join(dir, 'moves')).map(file => JSON.parse(readFileSync(join(dir, 'moves', file))))
  assert.equal(pending.filter(pairs => pairs.length).length, 1, 'only the blocked receipt remains pending')
})

for (const operation of ['acknowledge', 'discard', 'freezeCurrent', 'rekey']) {
  test(`an in-flight save finishes before ${operation}`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'tw-journal-order-'))
    const path = join(dir, 'talk-outline.md'), moved = join(dir, 'moved', 'talk-outline.md')
    const source = { outlinePath: path, baseDiskHash: baseHash, appVersion: 'test' }
    const store = createEditorJournal(join(dir, 'journal'))
    const text = 'keystrokes that are still being flushed'
    const { promise: entered, resolve: enter } = Promise.withResolvers()
    const { promise: released, resolve: release } = Promise.withResolvers()
    const originalOpen = fs.open
    t.mock.method(fs, 'open', async (...args) => {
      const handle = await originalOpen(...args)
      const sync = handle.sync.bind(handle)
      t.mock.method(handle, 'sync', async () => { enter(); await released; await sync() })
      return handle
    })
    const saving = store.save(source, text)
    try {
      const beforeFlush = await Promise.race([entered.then(() => true), Promise.resolve(saving).then(() => false)])
      assert.equal(beforeFlush, true, 'save must await an asynchronous file flush')
      const jobs = {
        acknowledge: () => store.acknowledge(path, text),
        discard: () => store.discard(path),
        freezeCurrent: () => store.freezeCurrent(path, () => false),
        rekey: () => store.rekey(path, moved),
      }
      const next = jobs[operation]()
      release()
      await Promise.all([saving, next])
      assert.equal(await store.read(path), null)
      if (operation === 'freezeCurrent') assert.equal((await store.offered(path, baseHash))?.text, text)
      if (operation === 'rekey') assert.equal((await store.read(moved))?.text, text)
    } finally {
      release()
      await saving
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test('while a save is flushing, adjacent pending saves coalesce without crossing an acknowledgement', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-journal-coalesce-'))
  const source = { outlinePath: join(dir, 'talk-outline.md'), baseDiskHash: baseHash, appVersion: 'test' }
  const other = { ...source, outlinePath: join(dir, 'other-outline.md') }
  const journalDir = join(dir, 'journal')
  const store = createEditorJournal(journalDir)
  const { promise: entered, resolve: enter } = Promise.withResolvers()
  const { promise: released, resolve: release } = Promise.withResolvers()
  let first = true
  const originalOpen = fs.open
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await originalOpen(...args)
    if (first) {
      first = false
      const sync = handle.sync.bind(handle)
      t.mock.method(handle, 'sync', async () => { enter(); await released; await sync() })
    }
    return handle
  })
  const writing = store.save(source, 'in flight')
  try {
    const beforeFlush = await Promise.race([entered.then(() => true), Promise.resolve(writing).then(() => false)])
    assert.equal(beforeFlush, true, 'the first save must still be in flight')
    const stale = store.save(source, 'superseded')
    const latest = store.save(source, 'latest before ack', { value: 1 })
    const ack = store.acknowledge(source.outlinePath, 'latest before ack')
    const clean = store.read(source.outlinePath)
    const following = store.save(source, 'after ack', { value: 2 })
    const independent = store.save(other, 'a different talk')
    // Another talk can write while this talk is waiting for fsync.
    assert.equal(await Promise.race([Promise.resolve(independent).then(() => 'other done'), Promise.resolve(writing).then(() => 'first done')]), 'other done')
    assert.equal((await store.read(other.outlinePath))?.text, 'a different talk')
    release()
    await Promise.all([writing, stale, latest, ack, following])
    assert.equal(await clean, null, 'acknowledge applies before the following save')
    assert.equal((await store.read(source.outlinePath))?.text, 'after ack')
    assert.deepEqual(await store.readUndo(source.outlinePath, 'after ack'), { value: 2 })
    const versions = join(journalDir, 'versions', keyOf(source.outlinePath))
    assert.deepEqual(readdirSync(versions).map(file => JSON.parse(readFileSync(join(versions, file), 'utf8')).text).sort(),
      ['in flight', 'latest before ack', 'after ack'].sort())
  } finally {
    release()
    await writing
    rmSync(dir, { recursive: true, force: true })
  }
})

for (const phase of ['before rename', 'after Markdown rename']) {
  test(`a process crash ${phase} leaves a complete journal draft`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tw-journal-crash-'))
    const source = { outlinePath: join(dir, 'talk-outline.md'), baseDiskHash: baseHash, appVersion: 'test' }
    const journalDir = join(dir, 'journal')
    try {
      await createEditorJournal(journalDir).save(source, 'old draft')
      // Crash the real writer in a child process. The hook reports the precise boundary
      // and keeps the child alive until this test sends SIGKILL.
      const code = `
        import fs from 'node:fs/promises'
        import { createEditorJournal } from ${JSON.stringify(new URL('../src/main/editor-journal.ts', import.meta.url).href)}
        const [dir, source, phase] = process.argv.slice(1)
        const pause = () => new Promise(() => {
          console.log('write paused')
          setInterval(() => {}, 1000)
        })
        const rename = fs.rename
        fs.rename = async (from, to) => {
          if (to.endsWith('.md') && phase === 'before rename') await pause()
          await rename(from, to)
          if (to.endsWith('.md') && phase === 'after Markdown rename') await pause()
        }
        await createEditorJournal(dir).save(JSON.parse(source), 'new draft')
      `
      const child = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--input-type=module', '-e', code,
        journalDir, JSON.stringify(source), phase], { stdio: ['ignore', 'pipe', 'inherit'] })
      const lines = createInterface({ input: child.stdout })
      const exited = once(child, 'exit')
      try {
        const result = await Promise.race([once(lines, 'line').then(([line]) => line), exited.then(() => 'child exited')])
        assert.equal(result, 'write paused')
      } finally {
        child.kill('SIGKILL')
        await exited
        lines.close()
      }
      const reopened = createEditorJournal(journalDir)
      const expected = phase === 'before rename' ? 'old draft' : 'new draft'
      assert.equal((await reopened.read(source.outlinePath))?.text, expected)
      await reopened.freezeCurrent(source.outlinePath, () => false)
      const offer = await reopened.offered(source.outlinePath, baseHash)
      assert.equal(offer?.text, expected)
      assert.equal(offer?.canRestore, phase === 'before rename', 'a stale sidecar cannot authorise Restore')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
}

test('a crash after the first collision freeze keeps both drafts and retries without a duplicate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-collision-crash-'))
  const journalDir = join(dir, 'journal')
  const recoveryDir = join(dir, 'recovery')
  const from = join(dir, 'from-outline.md')
  const to = join(dir, 'to-outline.md')
  const now = Date.now()
  try {
    const seed = createOutlineRecovery(recoveryDir, () => now)
    await seed.save(from, 'source draft')
    await seed.save(to, 'destination draft')
    const code = `
      import { createOutlineRecovery } from ${JSON.stringify(new URL('../src/main/outline-recovery.ts', import.meta.url).href)}
      import { createEditorJournal } from ${JSON.stringify(new URL('../src/main/editor-journal.ts', import.meta.url).href)}
      const [recoveryDir, journalDir, from, to, now] = process.argv.slice(1)
      const journal = createEditorJournal(journalDir)
      const recovery = createOutlineRecovery(recoveryDir, () => Number(now), {
        async preserveMoveCollision(path, copy, owner) {
          await journal.freeze(path, copy, undefined, owner.talkId, owner.receiptId)
          console.log('first draft committed')
          await new Promise(() => setInterval(() => {}, 1000))
        },
      })
      await recovery.rekey(from, to)
    `
    const child = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--input-type=module', '-e', code,
      recoveryDir, journalDir, from, to, String(now)], { stdio: ['ignore', 'pipe', 'inherit'] })
    const lines = createInterface({ input: child.stdout })
    const exited = once(child, 'exit')
    try {
      assert.equal(await Promise.race([once(lines, 'line').then(([line]) => line), exited.then(() => 'child exited')]),
        'first draft committed')
    } finally {
      child.kill('SIGKILL')
      await exited
      lines.close()
    }
    const journal = createEditorJournal(journalDir)
    const recovery = createOutlineRecovery(recoveryDir, () => now, {
      preserveMoveCollision: (path, copy, owner) => journal.freeze(path, copy, undefined, owner.talkId, owner.receiptId),
    })
    assert.equal(await recovery.collisionPending(to), true)
    assert.equal((await recovery.read(from))?.text, 'source draft')
    assert.equal((await recovery.read(to))?.text, 'destination draft')
    const first = await journal.offered(to, baseHash)
    assert.equal(first?.text, 'destination draft')
    await journal.dismissOffer(to, first.id)
    await recovery.retryCollisions()
    assert.equal(await recovery.collisionPending(to), false)
    assert.equal(await recovery.read(from), null)
    assert.equal(await recovery.read(to), null)
    const remaining = await journal.offered(to, baseHash)
    assert.equal(remaining?.text, 'source draft', 'an already answered offer does not reappear during retry')
    await journal.dismissOffer(to, remaining.id)
    assert.equal(await journal.offered(to, baseHash), null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

testMove('a damaged collision receipt keeps original files and permits an unrelated move', async ({dir, from, to}) => {
  const recoveryDir = join(dir, 'recovery')
  const recovery = createOutlineRecovery(recoveryDir)
  await recovery.save(from, 'original text')
  const raw = readdirSync(recoveryDir).find(name => name.endsWith('-outline.md'))
  const receipts = join(recoveryDir, 'move-collisions')
  mkdirSync(receipts)
  writeFileSync(join(receipts, '00000000-0000-0000-0000-000000000000.json'), '{invalid')
  await recovery.rekey(from, to)
  assert.equal((await recovery.read(to))?.text, 'original text')
  assert.equal(await recovery.read(from), null)
  assert.equal(readFileSync(join(recoveryDir, raw), 'utf8'), 'original text')
})

test('a collision retries readable inputs even when another input is missing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tw-collision-missing-'))
  const dir = join(root, 'recovery')
  const from = join(root, 'from-outline.md'), to = join(root, 'to-outline.md')
  let now = Date.now(), blocked = true
  const preserved = []
  const recovery = createOutlineRecovery(dir, () => now, {
    preserveMoveCollision(_, copy) {
      if (blocked) throw new Error('initial freeze fault')
      preserved.push(copy.text)
    },
  })
  try {
    await recovery.save(from, 'readable input')
    await recovery.save(to, 'missing input')
    await recovery.rekey(from, to)
    const missing = readdirSync(dir).find(name => name.endsWith('-outline.md') && name.startsWith('to-'))
    rmSync(join(dir, missing))
    blocked = false
    now += 1000
    await recovery.retryCollisions()
    assert.deepEqual(preserved, ['readable input'])
    assert.equal(await recovery.collisionPending(to), true)
    assert.equal((await recovery.read(from))?.text, 'readable input')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('retry backoff still applies when the retry update cannot be written', async t => {
  const root = mkdtempSync(join(tmpdir(), 'tw-collision-backoff-'))
  const dir = join(root, 'recovery')
  const from = join(root, 'from-outline.md'), to = join(root, 'to-outline.md')
  let now = Date.now(), failures = 0
  const recovery = createOutlineRecovery(dir, () => now, {
    preserveMoveCollision() { failures++; throw new Error('freeze fault') },
  })
  try {
    await recovery.save(from, 'source')
    await recovery.save(to, 'destination')
    const rename = fs.rename
    t.mock.method(fs, 'rename', async (source, target) => {
      if (failures && dirname(target) === join(dir, 'move-collisions')) throw new Error('cannot persist backoff')
      await rename(source, target)
    })
    await recovery.rekey(from, to)
    const first = failures
    await recovery.retryCollisions()
    assert.equal(failures, first)
    now += 1000
    await recovery.retryCollisions()
    assert.ok(failures > first)
    const second = failures
    now += 1000
    await recovery.retryCollisions()
    assert.equal(failures, second, 'the second failure still doubles the delay')
    assert.equal(await recovery.collisionPending(to), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('per-write history keeps hourly and daily samples as well as the 20 newest versions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-journal-samples-'))
  const journalDir = join(dir, 'journal')
  const path = join(dir, 'talk-outline.md')
  const folder = join(journalDir, 'versions', keyOf(path))
  const hour = 60 * 60_000
  const day = hour * 24
  const fixed = Math.floor(Date.now() / day) * day
  let now = fixed - 32 * day
  const store = createEditorJournal(journalDir, () => now)
  const source = { outlinePath: path, baseDiskHash: baseHash, appVersion: 'test' }
  try {
    for (const age of [32 * day, 29 * day, 2 * day, 23 * hour, 2 * hour, 0]) {
      for (let item = 0; item < (age === 0 ? 22 : 2); item++) {
        now = fixed - age + item
        await store.save(source, `${age}:${item}`)
      }
    }
    const archived = readdirSync(folder).map(file => JSON.parse(readFileSync(join(folder, file))).text)
    assert.deepEqual(new Set(archived), new Set([
      `${29 * day}:1`, `${2 * day}:1`, `${23 * hour}:1`, `${2 * hour}:1`,
      ...Array.from({ length: 20 }, (_, i) => `0:${i + 2}`),
    ]))
    assert.equal((await store.read(path))?.text, '0:21')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('pruning keeps live drafts, unanswered offers and pending moves, across an in-flight save', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-journal-retention-'))
  const journalDir = join(dir, 'journal')
  const path = join(dir, 'talk-outline.md')
  const moved = join(dir, 'elsewhere', 'talk-outline.md')
  const day = 24 * 60 * 60_000
  let now = Date.now()
  const source = { outlinePath: path, baseDiskHash: baseHash, appVersion: 'test' }
  const store = createEditorJournal(journalDir, () => now)
  try {
    await store.freeze(path, { text: 'answered draft', savedAt: now }, baseHash)
    const answered = await store.offered(path, baseHash)
    await store.dismissOffer(path, answered.id)
    await store.freeze(path, { text: 'unanswered draft', savedAt: now }, baseHash)
    const unanswered = await store.offered(path, baseHash)
    const other = join(dir, 'other-outline.md')
    await store.saveUndo(other, 'old undo', { old: true })
    await store.saveUndo(moved, 'existing target undo', { existing: true })
    await store.rekey(other, moved)
    const blockedPath = join(dir, 'blocked-outline.md')
    await store.freeze(blockedPath, { text: 'pending move draft', savedAt: now }, baseHash)
    const pendingOffer = await store.offered(blockedPath, baseHash)
    const blockedDestination = join(dir, 'blocked-destination-outline.md')
    mkdirSync(join(offerFolder(journalDir, blockedDestination), pendingOffer.id + '.json'), { recursive: true })
    await assert.rejects(store.rekey(blockedPath, blockedDestination))
    const moves = join(journalDir, 'moves')
    const completed = readdirSync(moves).find(name => name.endsWith('.done.json'))
    const pending = readdirSync(moves).find(name => name !== completed)
    assert.ok(completed && pending)
    const movedUndo = join(journalDir, 'moved-undo', keyOf(moved), editorTextHash('old undo') + '.json')
    const originalTime = new Date(now)
    utimesSync(movedUndo, originalTime, originalTime)
    now += 181 * day
    await store.freeze(other, { text: 'recently answered', savedAt: now }, baseHash)
    const recent = await store.offered(other, baseHash)
    await store.dismissOffer(other, recent.id)
    const { promise: entered, resolve: enter } = Promise.withResolvers()
    const { promise: released, resolve: release } = Promise.withResolvers()
    const originalOpen = fs.open
    let first = true
    t.mock.method(fs, 'open', async (...args) => {
      const handle = await originalOpen(...args)
      if (first) {
        first = false
        const sync = handle.sync.bind(handle)
        t.mock.method(handle, 'sync', async () => { enter(); await released; await sync() })
      }
      return handle
    })
    const saving = store.save(source, 'current draft', { current: true })
    try {
      await entered
      const pruning = store.prune()
      release()
      await Promise.all([saving, pruning])
    } finally { release(); await saving }
    assert.equal((await store.read(path))?.text, 'current draft')
    assert.deepEqual(await store.readUndo(path, 'current draft'), { current: true })
    assert.equal((await store.offered(path, baseHash))?.id, unanswered.id)
    assert.equal(existsSync(join(offerFolder(journalDir, path), answered.id + '.json')), false)
    assert.equal(existsSync(movedUndo), false)
    assert.deepEqual(await store.readUndo(moved, 'existing target undo'), { existing: true })
    assert.equal(existsSync(join(offerFolder(journalDir, other), recent.id + '.json')), true)
    assert.equal(existsSync(join(moves, completed)), false)
    assert.equal(existsSync(join(moves, pending)), true)
    assert.equal((await store.offered(blockedDestination, baseHash))?.text, pendingOffer.text)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the asynchronous writer flushes the renamed directory entry', { skip: process.platform === 'win32' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tw-journal-dir-sync-'))
  const target = join(dir, 'draft.md')
  const steps = []
  const open = fs.open
  t.mock.method(fs, 'open', async (path, ...args) => {
    const handle = await open(path, ...args)
    const sync = handle.sync.bind(handle)
    t.mock.method(handle, 'sync', async () => {
      steps.push(path === dir ? 'flush directory' : 'flush temporary file')
      if (path === dir) assert.equal(readFileSync(target, 'utf8'), 'draft')
      await sync()
    })
    return handle
  })
  try {
    const staged = await stageTextAtomicAsync(target, 'draft', 0o600)
    assert.deepEqual(steps, ['flush temporary file'])
    await staged.commit()
    assert.deepEqual(steps, ['flush temporary file', 'flush directory'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
