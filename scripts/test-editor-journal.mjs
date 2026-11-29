import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { recoveryPathHash } from '../src/main/outline-recovery.ts'
import { createEditorJournal, editorTextHash } from '../src/main/editor-journal.ts'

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
    store.save(input, first)
    throw new Error('Injected outline writer failure')
  } catch (error) { assert.match(error.message, /Injected outline writer failure/) }
  assert.equal(readFileSync(outlinePath, 'utf8'), disk)
  assert.deepEqual(createEditorJournal(dir).read(outlinePath), { text: first, savedAt: now })
  assert.equal(store.read(outlinePath, now), null, 'journal must be newer than the loaded file')
  assert.equal(store.read(outlinePath, now - 1)?.text, first)
  const current = readdirSync(dir).find(file => file.endsWith('.md'))
  assert.ok(current?.startsWith('talk-'))
  const note = JSON.parse(readFileSync(join(dir, current.replace(/\.md$/, '.json')), 'utf8'))
  for (const [key, value] of Object.entries(input)) assert.equal(note[key], value, key)
  assert.equal(note.savedAt, now)
  assert.equal(readFileSync(join(dir, current), 'utf8'), first)
  now++
  store.save(input, 'Later keystroke')
  store.acknowledge(outlinePath, first)
  assert.equal(store.read(outlinePath)?.text, 'Later keystroke', 'an old save must keep a newer draft')
  assert.equal(store.read(outlinePath, now + 1, editorTextHash(first))?.text, 'Later keystroke',
    'the mtime of the acknowledged earlier write does not hide later keystrokes')
  assert.equal(store.read(outlinePath, now + 1, editorTextHash('external edit')), null)
  store.acknowledge(outlinePath, 'Later keystroke')
  assert.equal(store.read(outlinePath), null)
  assert.equal(existsSync(join(dir, current)), false)

  if (process.platform !== 'win32') {
    // An unexpected link at the atomic destination cannot be followed or overwritten.
    symlinkSync(outlinePath, join(dir, current))
    assert.throws(() => store.save(input, 'Must never write the outline'), /symlink-refused/)
    assert.equal(readFileSync(outlinePath, 'utf8'), disk)
    assert.equal(readdirSync(dir).some(file => file.endsWith('.tmp')), false)
    rmSync(join(dir, current))
  }
  const archived = () => readdirSync(join(dir, 'versions', current.replace(/\.md$/, '')))
  assert.equal(archived().length, 2, 'acknowledging the current entry keeps the history')
  for (let i = 0; i < 25; i++) {
    now++
    store.save(input, String(i))
  }
  assert.equal(archived().length, 20)
  assert.equal(store.read(outlinePath)?.text, '24')
  now += 7 * 24 * 60 * 60_000 + 100
  store.prune()
  assert.deepEqual(archived(), [], 'history older than a week is pruned')
  assert.equal(store.read(outlinePath)?.text, '24', 'the current unsaved draft survives history pruning')
  store.discard(outlinePath)
  assert.equal(store.read(outlinePath), null)
  console.log('PASS local editor journal, independent of a failed outline write, compare-and-clear, retention')

  // Postmortem re-review: the app's own rename or move must carry drafts and offers with the talk.
  const renamed = join(fixture, 'renamed', 'talk-outline.md')
  store.save(input, 'hung-save draft')
  store.saveUndo(outlinePath, 'hung-save draft', { value: 1 })
  store.freeze(outlinePath, { text: 'offered before rename', savedAt: now }, input.baseDiskHash)
  store.rekey(outlinePath, renamed)
  assert.equal(store.read(outlinePath), null, 'nothing is left under the old path')
  assert.equal(store.read(renamed)?.text, 'hung-save draft', 'the current draft follows a rename')
  assert.deepEqual(store.readUndo(renamed, 'hung-save draft'), { value: 1 }, 'undo history follows a rename')
  assert.equal(store.offered(outlinePath, input.baseDiskHash), null)
  assert.equal(store.offered(renamed, input.baseDiskHash)?.text, 'offered before rename', 'a frozen offer follows a rename')
  const moved = join(fixture, 'elsewhere', 'renamed', 'talk-outline.md')
  store.rekey(join(fixture, 'renamed'), join(fixture, 'elsewhere', 'renamed'), { under: true })
  assert.equal(store.read(moved)?.text, 'hung-save draft', 'a folder move carries the draft')
  assert.equal(store.offered(moved, input.baseDiskHash)?.text, 'offered before rename', 'a folder move carries the offer')
  store.save({ ...input, outlinePath: renamed }, 'a newer draft already at the destination')
  store.rekey(moved, renamed)
  assert.equal(store.read(renamed)?.text, 'a newer draft already at the destination', 'a rekey never overwrites the destination draft')
  const offers = []
  for (let o = store.offered(renamed, input.baseDiskHash); o; o = store.offered(renamed, input.baseDiskHash)) {
    offers.push(o.text); store.dismissOffer(renamed, o.id)
  }
  assert.ok(offers.includes('hung-save draft'), 'the displaced draft is kept as an offer at the destination')
  assert.ok(offers.includes('offered before rename'), 'the earlier offer is still there')
  const interrupted = join(fixture, 'interrupted-outline.md')
  const interruptedTarget = join(fixture, 'new-interrupted-outline.md')
  store.save({ ...input, outlinePath: interrupted }, 'text that the old note describes')
  const interruptedFile = readdirSync(dir).find(file => /^interrupted-.*[.]md$/.test(file))
  writeFileSync(join(dir, interruptedFile), 'draft written before its note')
  store.rekey(interrupted, interruptedTarget)
  store.freezeCurrent(interruptedTarget, () => false)
  const unverified = store.offered(interruptedTarget, input.baseDiskHash)
  assert.equal(unverified?.text, 'draft written before its note')
  assert.equal(unverified.canRestore, false, 'a stale note must never grant Restore after rekey')
  assert.equal(unverified.baseDiskHash, undefined)
  console.log('PASS editor journal drafts, undo and offers follow the app\'s own rename and folder move')
} finally { rmSync(fixture, { recursive: true, force: true }) }

const keyOf = path => `${basename(path, '-outline.md')}-${recoveryPathHash(path)}`
const offerFolder = (dir, path) => join(dir, 'offered', keyOf(path))
const baseHash = editorTextHash('loaded text')

function testMove(name, run) {
  test(name, () => {
    const root = mkdtempSync(join(tmpdir(), 'tw-journal-move-'))
    try {
      const dir = join(root, 'journal')
      run({
        dir, store: createEditorJournal(dir),
        from: join(root, 'old', 'talk-outline.md'),
        to: join(root, 'moved', 'talk-outline.md'),
        later: join(root, 'later', 'talk-outline.md'),
      })
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
}

testMove('standalone undo follows a category move and preserves destination history by document hash', ({dir, store, from, to, later}) => {
  store.saveUndo(from, 'same talk bytes', { moved: true })
  store.saveUndo(to, 'another saved document', { destination: true })
  store.rekey(dirname(from), dirname(to), { under: true })
  assert.deepEqual(store.readUndo(to, 'same talk bytes'), { moved: true })
  assert.deepEqual(store.readUndo(to, 'another saved document'), { destination: true })
  assert.equal(store.readUndo(to, 'unrelated'), null)
  assert.equal(store.readUndo(from, 'same talk bytes'), null)
  store.rekey(dirname(to), dirname(later), { under: true })
  assert.deepEqual(createEditorJournal(dir).readUndo(later, 'same talk bytes'), { moved: true })
  assert.deepEqual(createEditorJournal(dir).readUndo(later, 'another saved document'), { destination: true })
})

testMove('an interrupted offer rekey writes its destination owner first and resumes on the next move', ({dir, store, from, to, later}) => {
  store.freeze(from, { text: 'first draft', savedAt: 1 }, baseHash)
  store.freeze(from, { text: 'second draft', savedAt: 2 }, baseHash)
  store.freeze(from, { text: 'third draft', savedAt: 3 }, baseHash)
  const second = readdirSync(offerFolder(dir, from)).find(file => file.startsWith('2-'))
  const blocked = join(offerFolder(dir, to), second)
  mkdirSync(blocked, { recursive: true })
  try { store.rekey(dirname(from), dirname(to), { under: true }) } catch { /* injected filesystem failure */ }
  assert.equal(JSON.parse(readFileSync(join(offerFolder(dir, to), 'owner.json'), 'utf8')).outlinePath, to)
  assert.equal(store.offered(to, baseHash)?.text, 'first draft')
  assert.equal(store.offered(to, baseHash, second.slice(0, -5))?.text, 'second draft', 'the pending receipt exposes the source offer')
  assert.ok(readdirSync(offerFolder(dir, to)).some(file => file.startsWith('3-')), 'the next offer moves even when one is blocked')
  store.save({ outlinePath: from, baseDiskHash: baseHash, appVersion: 'test' }, 'new occupant after the move')
  rmSync(blocked, { recursive: true })
  const reopened = createEditorJournal(dir)
  reopened.rekey(dirname(to), dirname(later), { under: true })
  const first = reopened.offered(later, baseHash)
  assert.equal(first?.text, 'first draft')
  assert.equal(reopened.dismissOffer(later, first.id), true)
  assert.equal(reopened.offered(later, baseHash)?.text, 'second draft', 'the later move carries the remainder too')
  assert.equal(reopened.read(from)?.text, 'new occupant after the move', 'retry touches only the unfinished move steps')
  assert.equal(reopened.offered(from, baseHash), null)
  assert.equal(reopened.offered(to, baseHash), null)
})

testMove('category rekey discovers ownerless offers and Markdown with no note', ({dir, store, from, to}) => {
  mkdirSync(dirname(to), { recursive: true })
  writeFileSync(to, 'disk bytes in the moved folder')
  store.freeze(from, { text: 'legacy offer from before owner metadata', savedAt: 1 }, baseHash)
  const oldFolder = offerFolder(dir, from)
  rmSync(join(oldFolder, 'owner.json'))
  const oldOffer = readdirSync(oldFolder)[0]
  writeFileSync(join(oldFolder, oldOffer), JSON.stringify({ text: 'legacy offer from before owner metadata', savedAt: 1, baseDiskHash: baseHash }))
  writeFileSync(join(dir, keyOf(from) + '.md'), 'first journal write before its note')
  store.rekey(dirname(from), dirname(to), { under: true })
  const legacy = store.offered(to, baseHash)
  assert.equal(legacy?.text, 'legacy offer from before owner metadata')
  assert.equal(store.dismissOffer(to, legacy.id), true)
  const markdown = store.offered(to, baseHash)
  assert.equal(markdown?.text, 'first journal write before its note')
  assert.equal(markdown.canRestore, false)
  assert.equal(store.offered(from, baseHash), null)
})

testMove('offer payloads can identify a folder whose owner note went missing', ({dir, store, from, to}) => {
  store.freeze(from, { text: 'offer with its own path', savedAt: 1 }, baseHash)
  rmSync(join(offerFolder(dir, from), 'owner.json'))
  store.rekey(dirname(from), dirname(to), { under: true })
  assert.equal(store.offered(to, baseHash)?.text, 'offer with its own path')
})

testMove('archived journal versions follow a move even when the current entry was acknowledged', ({dir, store, from, to}) => {
  store.save({ outlinePath: from, baseDiskHash: baseHash, appVersion: 'test' }, 'archived draft')
  store.acknowledge(from, 'archived draft')
  store.rekey(dirname(from), dirname(to), { under: true })
  const folder = join(dir, 'versions', keyOf(to))
  const version = JSON.parse(readFileSync(join(folder, readdirSync(folder)[0]), 'utf8'))
  assert.equal(version.text, 'archived draft')
  assert.equal(version.outlinePath, to)
  assert.deepEqual(readdirSync(join(dir, 'versions', keyOf(from))), [])
})
