// Real CodeMirror and StatusBar with a simulated main process, in bundled headless Chromium.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { createEditorJournal, editorTextHash } from '../src/main/editor-journal.ts'

const scratch = await mkdtemp(join(tmpdir(), 'tw-unsaved-dom-'))
const path = join(scratch, 'fixture-outline.md')
const journalDir = join(scratch, 'recovery', 'journal')
const journal = createEditorJournal(journalDir)
const base = '# Talk\n\n## First slide\n{id=first}\n\n- Old text\n'
let browser
try {
  await build({
    stdin: { contents: `
import React, {useState} from 'react'
import {createRoot} from 'react-dom/client'
import {EditorView} from '@codemirror/view'
import {undoDepth} from '@codemirror/commands'
import Editor from './src/renderer/src/components/Editor.tsx'
import StatusBar from './src/renderer/src/components/StatusBar.tsx'
import {outlineDiskChanges, reloadFromDisk} from './src/renderer/src/lib/outlineDiskChange.ts'
import {applyOutlineMerge, prepareOutlineMerge} from './src/renderer/src/lib/outlineReconcile.ts'
window.tw = {
  talk: {
    readOutline: async () => window.disk,
    writeOutline: async (_path, text) => {
      window.attempts++
      if (window.mode === 'throw') throw Error('IPC failed')
      if (window.mode === 'hung') return new Promise(() => {})
      if (window.mode !== 'ok') return { ok: false, refused: window.mode }
      window.disk = text
      return { ok: true, collisions: [] }
    },
    journal: async (path, text, snapshot) => {
      const result = await window.ipcJournal(path, text, snapshot)
      window.lastJournal = text
      return result
    },
    editorHistory: (path, text) => window.ipcHistory(path, text),
    outlineRecovery: path => window.ipcRecovery?.(path),
    saveOutlineCopy: async (path, text) => { window.copy = { path, text }; return { ok: true } }
  },
  vault: {onTalkMetaUpdated: () => () => {}},
  workFiles: {list: async () => null}
}
function Fixture() {
  const [dirty, setDirty] = useState(false)
  const [stalled, setStalled] = useState(false)
  return <>
    <Editor talk={{outlinePath: window.path, path: '/', slug: 'fixture', title: 'Fixture'}}
      content={window.disk} viewMode="markdown" onContentChange={() => {}}
      onDirty={setDirty} onSaveStalled={setStalled}
      registerReadDoc={fn => { window.readDoc = fn }}
      registerReplaceDoc={fn => { window.replaceDoc = fn }}/>
    <StatusBar workspace dirty={dirty} saveStalled={stalled} />
  </>
}
window.mount = () => createRoot(document.querySelector('#root')).render(<Fixture />)
window.view = () => {
  const node = document.querySelector('.cm-editor')
  return node && EditorView.findFromDOM(node)
}
window.undoDepth = () => undoDepth(window.view().state)
window.recoveryOffer = () => outlineDiskChanges.get(window.path)
const diskResolver = () => ({
  store: outlineDiskChanges,
  settled: async () => {},
  queue: (_path, work) => work(),
  diskVersion: async () => ({ text: window.disk, hash: 'observed' }),
  accept: () => new Promise(resolve => { window.finishAcceptance = resolve }),
  readBase: () => window.readDoc().base,
  readBuffer: () => window.readDoc().text,
  replaceBuffer: (_path, text, opts) => window.replaceDoc(text, opts) !== null,
  confirmDiskBuffer: (_path, diskHash) => window.replaceDoc('', { diskHash, diskAcceptance: 'accepted' }),
})
window.reloadFromDisk = () => reloadFromDisk(window.path, diskResolver())
window.autoReloadFromDisk = async () => {
  const deps = diskResolver()
  const plan = await prepareOutlineMerge(window.path, deps)
  return applyOutlineMerge(window.path, plan.review, {}, deps)
}
window.blockRetry = () => outlineDiskChanges.report({ outlinePath: window.path, kind: 'changed', hash: 'external', changedAt: Date.now() })
window.unblockRetry = () => outlineDiskChanges.clear(window.path, 'external')
`, resolveDir: join(import.meta.dirname, '..'), sourcefile: 'unsaved-fixture.tsx', loader: 'tsx' },
    bundle: true, define: { __TW_SECURITY_TEST__: 'false' }, platform: 'browser',
    format: 'iife', jsx: 'automatic', outfile: join(scratch, 'fixture.js'), logLevel: 'silent'
  })
  await writeFile(join(scratch, 'fixture.html'), '<meta charset="utf-8"><div id="root"></div><script src="fixture.js"></script>')
  browser = await chromium.launch({ headless: true })
  const errors = []
  for (const mode of ['ownership', 'throw', 'hung', 'ownership-unavailable', 'empty-over-nonempty']) {
    const page = await browser.newPage()
    try {
      await page.exposeFunction('ipcJournal', async (path, text, snapshot) => {
        if (snapshot?.dirty !== false) {
          await journal.save({ outlinePath: path, baseDiskHash: editorTextHash(base), appVersion: 'test' }, text, snapshot?.history)
        } else {
          await journal.saveUndo(path, text, snapshot.history)
        }
        return true
      })
      await page.exposeFunction('ipcHistory', (path, text) => journal.readUndo(path, text))
      await page.exposeFunction('ipcRecovery', async path => {
        const draft = await journal.read(path)
        return draft && { ...draft, id: 'fixture-recovery', canRestore: true, baseDiskHash: editorTextHash(base) }
      })
      await journal.discard(path)
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(pathToFileURL(join(scratch, 'fixture.html')).href)
      await page.clock.install({ time: new Date('2026-11-28T15:00:00Z') })
      await page.evaluate(({path, base, mode}) => {
        Object.assign(window, {path, disk: base, mode, attempts: 0})
        window.mount()
      }, {path, base, mode})
      await page.waitForFunction(() => window.view()?.state.doc.toString() === window.disk)
      await page.evaluate(() => {
        const view = window.view()
        view.dispatch({ changes: { from: view.state.doc.length, insert: '- Unsaved edit\n' } })
      })
      const edited = base + '- Unsaved edit\n'
      const bar = page.locator('.editor-save-warning').filter({ hasText: 'Your edits have not been written to the talk file.' })
      const status = page.locator('[data-status-saved]')
      await page.clock.runFor(2_200)
      assert.equal(await page.evaluate(() => window.attempts), 1, mode)
      if (mode === 'hung') {
        await page.waitForFunction(expected => window.lastJournal === expected, edited, { timeout: 3000 })
        const entries = await readdir(journalDir)
        const current = entries.find(file => file.endsWith('.md'))
        assert.ok(current, 'the dirty editor writes a journal before the hung outline save settles')
        assert.equal(await readFile(join(journalDir, current), 'utf8'), edited)
      }
      assert.equal(await bar.isVisible(), mode !== 'hung', mode)
      assert.equal(await status.getAttribute('data-save-stalled'), null, mode)
      if (mode === 'ownership-unavailable') {
        assert.match(await bar.innerText(), /temporarily unavailable/)
        await page.evaluate(() => { window.mode = 'ok'; window.blockRetry() })
        await page.clock.runFor(5_000)
        assert.equal(await page.evaluate(() => window.attempts), 1, 'retry waits while a disk change is unresolved')
        await page.evaluate(() => window.unblockRetry())
        await page.clock.runFor(5_200)
        assert.equal(await page.evaluate(() => window.disk), edited, 'retry without another keystroke')
        assert.equal(await bar.isVisible(), false, mode)
        continue
      }
      await page.clock.runFor(18_600)
      assert.equal(await bar.isVisible(), true, mode)
      assert.equal(await status.getAttribute('data-save-stalled'), 'true', mode)
      await page.clock.runFor(8_100)
      assert.equal(await bar.isVisible(), true, mode)
      await bar.getByRole('button', { name: 'Save a copy…' }).click()
      await page.waitForFunction(() => !!window.copy)
      assert.deepEqual(await page.evaluate(() => window.copy), { path, text: edited })
      assert.equal(await bar.isVisible(), true, 'saving a copy leaves the warning in place')
      if (mode === 'ownership') {
        assert.match(await bar.innerText(), /Reopen the talk/)
        assert.equal(await bar.getByRole('button', { name: 'Save again', exact: true }).count(), 0)
      } else if (mode !== 'hung') {
        if (mode === 'empty-over-nonempty') assert.match(await bar.innerText(), /empty outline/)
        else assert.match(await bar.innerText(), /couldn’t confirm the write/)
        await page.evaluate(() => { window.mode = 'ok' })
        await bar.getByRole('button', { name: 'Save again', exact: true }).click()
        await page.waitForFunction(expected => window.disk === expected, edited)
        await page.clock.runFor(500)
        assert.equal(await bar.isVisible(), false, mode)
      } else {
        await page.reload()
        await page.evaluate(({path, base}) => {
          Object.assign(window, {path, disk: base, mode: 'ok', attempts: 0})
          window.mount()
        }, {path, base})
        await page.waitForFunction(() => window.recoveryOffer()?.kind === 'recovery')
        assert.equal((await journal.read(path))?.text, edited, 'reopen offers the journalled text')
        console.log('PASS the journal reaches disk under a hung save and is offered on reopen')
      }
      console.log(`PASS persistent save warning, watchdog and copy actions: ${mode}`)
    } finally { await page.close() }
  }
  const reloadPage = await browser.newPage()
  try {
    const snapshots = []
    await reloadPage.exposeFunction('ipcJournal', (_path, text, snapshot) => {
      snapshots.push({ text, dirty: snapshot.dirty })
      return true
    })
    await reloadPage.exposeFunction('ipcHistory', () => null)
    await reloadPage.goto(pathToFileURL(join(scratch, 'fixture.html')).href)
    await reloadPage.clock.install({ time: new Date('2026-11-28T15:00:00Z') })
    await reloadPage.evaluate(({path, base}) => {
      Object.assign(window, {path, disk: base, mode: 'ownership', attempts: 0})
      window.mount()
    }, {path, base})
    await reloadPage.waitForFunction(() => window.view()?.state.doc.toString() === window.disk)
    const typed = base + '- Unsaved before Reload\n'
    const observed = base + '- External edit\n'
    await reloadPage.evaluate(({typed, observed}) => {
      window.view().dispatch({ changes: { from: 0, to: window.view().state.doc.length, insert: typed } })
      window.blockRetry()
      window.disk = observed
      window.reloadResult = window.reloadFromDisk()
    }, {typed, observed})
    await reloadPage.waitForFunction(() => !!window.finishAcceptance)
    await reloadPage.clock.runFor(2_500)
    assert.ok(snapshots.some(s => s.text === typed && s.dirty), 'while acceptance waits, the editor journals the typed draft')
    assert.equal(snapshots.some(s => !s.dirty), false, 'Reload must not journal clean while disk acceptance waits')
    assert.equal(await reloadPage.evaluate(async () => {
      window.finishAcceptance({ ok: false, change: null })
      return (await window.reloadResult).ok
    }), false)
    assert.equal(await reloadPage.evaluate(() => window.readDoc().text), typed, 'rejected Reload keeps the draft in the editor')
    await reloadPage.evaluate(() => { window.finishAcceptance = null; window.reloadResult = window.reloadFromDisk() })
    await reloadPage.waitForFunction(() => !!window.finishAcceptance)
    assert.equal(await reloadPage.evaluate(async () => {
      const view = window.view()
      view.dispatch({ changes: { from: view.state.doc.length, insert: '- Typed during acceptance\n' } })
      window.finishAcceptance({ ok: true })
      return (await window.reloadResult).ok
    }), false)
    assert.equal(await reloadPage.evaluate(() => window.readDoc().text), typed + '- Typed during acceptance\n')
    await reloadPage.evaluate(() => { window.finishAcceptance = null; window.reloadResult = window.reloadFromDisk() })
    await reloadPage.waitForFunction(() => !!window.finishAcceptance)
    assert.equal(await reloadPage.evaluate(async () => {
      window.finishAcceptance({ ok: true })
      return (await window.reloadResult).ok
    }), true)
    await reloadPage.clock.runFor(2_500)
    assert.ok(snapshots.some(s => s.text === observed && !s.dirty), 'accepted Reload journals the adopted disk document as clean')
    console.log('PASS Reload preserves and journals typed text until disk acceptance succeeds')
    const nextDisk = observed + '- Another external edit\n'
    await reloadPage.evaluate(nextDisk => {
      window.finishAcceptance = null
      window.disk = nextDisk
      window.reloadResult = window.autoReloadFromDisk()
    }, nextDisk)
    await reloadPage.waitForFunction(() => !!window.finishAcceptance)
    assert.equal(await reloadPage.evaluate(() => window.readDoc().text), nextDisk, 'automatic reconciliation stages the text before accepting it')
    await reloadPage.clock.runFor(2_500)
    assert.equal(snapshots.some(s => s.text === nextDisk && !s.dirty), false, 'the staged disk version must not journal clean')
    assert.equal(await reloadPage.evaluate(async () => {
      window.finishAcceptance({ ok: true })
      return (await window.reloadResult).kind
    }), 'reloaded')
    await reloadPage.clock.runFor(2_500)
    assert.ok(snapshots.some(s => s.text === nextDisk && !s.dirty), 'an accepted automatic reload journals clean')
    console.log('PASS automatic reconciliation stages disk text and journals clean only after acceptance')
  } finally { await reloadPage.close() }
  const undoPage = await browser.newPage()
  try {
    undoPage.on('pageerror', error => errors.push(error.message))
    const undoPath = join(scratch, 'undo-outline.md')
    await undoPage.exposeFunction('ipcJournal', async (path, text, snapshot) => {
      if (snapshot) await journal.saveUndo(path, text, snapshot.history)
      return true
    })
    await undoPage.exposeFunction('ipcHistory', (path, text) => journal.readUndo(path, text))
    const open = async text => {
      await undoPage.goto(pathToFileURL(join(scratch, 'fixture.html')).href)
      await undoPage.clock.install({ time: new Date('2026-11-28T15:00:00Z') })
      await undoPage.evaluate(({path, text}) => {
        Object.assign(window, {path, disk: text, mode: 'ok', attempts: 0})
        window.mount()
      }, {path: undoPath, text})
      await undoPage.waitForFunction(() => window.view()?.state.doc.toString() === window.disk)
    }
    await open(base)
    await undoPage.evaluate(() => {
      const view = window.view()
      view.dispatch({changes: {from: view.state.doc.length, insert: '- Undo after reload\n'}})
    })
    await undoPage.clock.runFor(2_500)
    const saved = await undoPage.evaluate(() => window.disk)
    assert.equal(saved, base + '- Undo after reload\n')
    await undoPage.waitForFunction(expected => window.lastJournal === expected, saved, { timeout: 3000 })
    assert.ok(await journal.readUndo(undoPath, saved), 'the journal keeps the saved document’s undo stack')
    await open(saved)
    assert.equal(await undoPage.evaluate(() => window.undoDepth()), 1, 'the matching stack is installed')
    await undoPage.locator('.cm-content').focus()
    const undoKey = process.platform === 'darwin' ? 'Meta+z' : 'Control+z'
    await undoPage.keyboard.press(undoKey)
    assert.equal(await undoPage.evaluate(() => window.view().state.doc.toString()), base,
      'undo after a reload restores the previous text')
    await open(saved + '- External edit\n')
    await undoPage.locator('.cm-content').focus()
    await undoPage.keyboard.press(undoKey)
    assert.equal(await undoPage.evaluate(() => window.view().state.doc.toString()), saved + '- External edit\n',
      'an external edit prevents restoring history from another document')
    console.log('PASS undo survives reload and matches the loaded document')
  } finally { await undoPage.close() }
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  await rm(scratch, { recursive: true, force: true })
}
