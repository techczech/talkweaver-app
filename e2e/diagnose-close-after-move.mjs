// Built Electron, hidden, with a private copy of the shipped example vault. Exercises the ordinary
// BrowserWindow.close/app.quit routes; never the installed app, a real vault, or Playwright teardown as the verdict.
import { evaluateMain, runInMain } from './lib/main-process-evaluate.mjs'
import assert from 'node:assert/strict'
import { createAppScratch, launchApp } from './lib/launch-app.mjs'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openTalkByTitle } from './lib/talklist.mjs'
import { resolveSlideId } from '../compiler/scripts/lib/slide-id.mjs'

const repo = resolve('.')
await using appScratch = createAppScratch()
const scratch = appScratch.root
const sleep = ms => new Promise(r => setTimeout(r, ms))
const env = { ...process.env, TW_E2E: '1', TW_REC_TEST: '1' }
delete env.ELECTRON_RUN_AS_NODE
let app
let ownedProcess
let checks = 0
async function cleanup() {
  const closing = app
  const proc = ownedProcess
  app = undefined
  ownedProcess = undefined
  // Playwright can dispose the application handle as soon as the child quits.
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return
  let timer
  try { await Promise.race([appScratch.closeApp(closing).catch(() => {}), new Promise(r => { timer = setTimeout(r, 2000) })]) }
  finally {
    clearTimeout(timer)
    if (proc.exitCode === null && proc.signalCode === null) {
      const exited = new Promise(r => proc.once('exit', r))
      proc.kill('SIGKILL')
      await exited
    }
  }
}
async function waitFor(fn, label, ms = 8000) {
  const start = Date.now()
  while (Date.now() - start < ms) { if (await fn()) return; await sleep(50) }
  throw new Error(label)
}
try {
  const undoCases = [{ move: 'command', quit: true, undo: true }, { move: 'drag', quit: false, undo: true }]
  const stallCase = { move: 'command', quit: false, stall: true }
  const cases = process.env.TW_CLOSE_CASE === 'undo' ? undoCases
    : process.env.TW_CLOSE_CASE === 'stall' ? [stallCase]
    : [...Array.from({ length: 20 }, (_, i) => ({ move: i % 2 ? 'command' : 'drag', quit: i % 4 < 2, slow: i >= 16 })), ...undoCases, stallCase]
  for (const [i, scenario] of cases.entries()) {
    const root = join(scratch, String(i)), vault = join(root, 'vault'), ud = join(root, 'userData')
    mkdirSync(ud, { recursive: true })
    cpSync(join(repo, 'resources/example-vault'), vault, { recursive: true })
    const outline = join(vault, 'garden-notes/garden-notes-outline.md')
    if (scenario.undo) writeFileSync(outline, readFileSync(outline, 'utf8').replace('{id=g1}\n', ''))
    const original = readFileSync(outline, 'utf8')
    writeFileSync(join(ud, 'config.json'), JSON.stringify({ vaultRoot: vault, openInView: 'outline' }))
    const delay = join(root, 'save-delay')
    app = (await launchApp({
      scratch: appScratch,
      userData: ud,
      env: { ...env, TW_UPDATE_TEST_SAVE_DELAY_FILE: delay },
      args: ['.', '--use-mock-keychain'],
    })).app
    const proc = ownedProcess = app.process()
    assert.ok(proc, 'the test owns the Electron child')
    const exited = new Promise(r => proc.once('exit', (code, signal) => r({ code, signal })))
    const page = await app.firstWindow()
    page.setDefaultTimeout(10000)
    assert.equal(await evaluateMain(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().every(w => !w.isVisible())), true)
    await openTalkByTitle(page, 'Garden notes', { view: 'outline' })
    await page.locator('.cm-content').waitFor()
    await page.getByTestId('grid-toggle').click()
    const cards = page.locator('.grid-view .grid-cell[draggable="true"]')
    const first = cards.filter({ hasText: 'Where the plot is' }).first()
    const next = cards.filter({ hasText: 'What we grow' }).first()
    await first.waitFor()
    if (scenario.move === 'drag') {
      await first.scrollIntoViewIfNeeded()
      await page.evaluate(([s, d]) => {
        const dt = new DataTransfer()
        for (const [el, type] of [[s, 'dragstart'], [d, 'dragenter'], [d, 'dragover'], [d, 'drop'], [s, 'dragend']])
          el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }))
      }, [await first.elementHandle(), await next.elementHandle()])
    } else {
      await first.click()
      await page.keyboard.press('Meta+ArrowDown')
    }
    const disk = () => readFileSync(outline, 'utf8')
    await waitFor(() => disk().indexOf('### Where the plot is') > disk().indexOf('### What we grow'), 'the move was saved')
    if (scenario.undo) {
      const moved = disk()
      const idOfMovedSlide = text => {
        const lines = text.split('\n')
        return resolveSlideId(lines, lines.findIndex(line => line.startsWith('### Where the plot is')))?.id
      }
      const id = idOfMovedSlide(moved)
      assert.ok(id, 'the first save assigned the moved slide an ID')
      await page.locator('.grid-view').focus()
      await page.keyboard.press('Meta+z')
      await waitFor(() => disk().indexOf('### Where the plot is') < disk().indexOf('### What we grow'), 'the undo was saved')
      const undone = disk()
      assert.equal(idOfMovedSlide(undone), id, 'autosave after Undo retains the moved slide ID')
      await page.keyboard.press('Meta+Shift+z')
      await waitFor(() => disk() === moved, 'redo saves the exact moved bytes')
      await page.keyboard.press('Meta+z')
      await waitFor(() => disk() === undone, 'undo again saves the exact undone bytes')
    } else {
      await page.getByTestId('outline-toggle').click()
      if (scenario.slow) writeFileSync(delay, '1500')
      await page.locator('.cm-content').click()
      await page.keyboard.press('Meta+ArrowDown')
      await page.keyboard.press('End')
      await page.keyboard.type(` CLOSE_EDIT_${i}`)
      if (scenario.slow) await sleep(1000) // the 900ms autosave has started and is waiting in main
    }
    await page.getByTestId('outline-toggle').click()
    await page.locator('.cm-content').waitFor()
    const held = await page.evaluate(() => document.querySelector('.cm-content').cmTile.root.view.state.doc.toString())
    if (scenario.stall) {
      // First confirmation asks for a revision write; that write is held beyond the save-phase ceiling.
      await runInMain(app, ({ ipcMain }) => {
        const handlers = ipcMain._invokeHandlers
        const confirm = handlers.get('window:confirm-close'), write = handlers.get('talk:write-outline')
        let resave = true, held = false
        handlers.set('window:confirm-close', (event, ...args) => {
          if (resave) { resave = false; held = true; return 'resave' }
          return confirm(event, ...args)
        })
        handlers.set('talk:write-outline', async (event, ...args) => {
          if (held) { held = false; await new Promise(resolve => { globalThis.__releaseCloseSave = resolve }) }
          return write(event, ...args)
        })
      })
    }
    let closed = false
    page.once('close', () => { closed = true })
    const started = Date.now()
    let quitResult
    if (scenario.quit) {
      // Electron may already have completed its normal Quit while the Node process waits for
      // Playwright's debugger. Observe both so a debugger wait cannot hide a product hang.
      let stderr = ''
      quitResult = new Promise(resolve => proc.stderr.on('data', bytes => {
        stderr += String(bytes)
        if (stderr.includes('Waiting for the debugger to disconnect...')) {
          const code = /TALKWEAVER_QUIT_RESULT=(\d+)/.exec(stderr)?.[1]
          if (code !== undefined) resolve({ code: Number(code), signal: null })
        }
      }))
      await runInMain(app, ({ app: a }) => {
        a.once('quit', (_event, code) => process.stderr.write(`TALKWEAVER_QUIT_RESULT=${code}\n`))
        a.quit()
      })
    } else await runInMain(app, w => w.close(), undefined, (await app.browserWindow(page)))
    if (scenario.stall) {
      await page.getByText('The talk could not finish saving, so this window stayed open.', { exact: false }).waitFor({ timeout: 12000 })
      assert.equal(closed, false, 'a timed-out save keeps the work open')
      assert.equal(await page.locator('[data-close-freeze]').count(), 0, 'the editor is usable again')
      await page.locator('.cm-content').click()
      await page.keyboard.press('Meta+ArrowDown')
      await page.keyboard.press('End')
      await page.keyboard.type(' AFTER_TIMEOUT')
      await runInMain(app, () => globalThis.__releaseCloseSave())
      await waitFor(() => disk().includes('AFTER_TIMEOUT'), 'typing after the ceiling is saved')
      assert.equal(closed, false, 'a late save cannot close the unfrozen editor')
      await runInMain(app, w => w.close(), undefined, (await app.browserWindow(page)))
    }
    if (scenario.quit) {
      let timer
      try {
        const result = await Promise.race([exited, quitResult, new Promise(r => { timer = setTimeout(() => r(null), 8000) })])
        assert.deepEqual(result, { code: 0, signal: null }, 'ordinary quit completes with exit code zero')
        await waitFor(() => closed || page.isClosed(), 'ordinary quit closes the editor window')
      }
      finally { clearTimeout(timer) }
    } else await waitFor(() => closed, 'ordinary window close finishes')
    const after = disk()
    // Main may stamp the id undo intentionally left out; every authored line still has to be on disk.
    const authored = t => t.split('\n').filter(l => !/^\s*\{id=[^}]+\}\s*$/.test(l)).join('\n')
    if (scenario.stall) assert.ok(after.includes('AFTER_TIMEOUT'), 'typing after timeout survives the next close')
    else assert.equal(authored(after), authored(held), 'the whole authored buffer is saved')
    assert.equal(after.includes(`CLOSE_EDIT_${i}`), !scenario.undo)
    if (scenario.undo) assert.equal(authored(after), authored(original), 'undo restores the original authored text')
    console.log(`PASS ${++checks}: ${JSON.stringify(scenario)} closed in ${Date.now() - started}ms, all authored text saved`)
    await cleanup()
  }
} finally {
  try { await cleanup() }
  finally { await appScratch.close() }
}
// Both the owned app and its private vault are gone. A Playwright connection can
// still hold the test's Node process open after Electron's debugger teardown.
await new Promise(resolve => process.stdout.write(`close after move: ${checks} checks passed\n`, resolve))
process.exit(0)
