import { evaluateMain, runInMain } from './lib/main-process-evaluate.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron } from 'playwright'
import { ensureFreshBuild } from './lib/ensure-fresh-build.mjs'
import { openTalkByTitle, showTalkView } from './lib/talklist.mjs'

const repo = process.cwd()
await ensureFreshBuild(repo)
const scratch = mkdtempSync(join(tmpdir(), 'tw-present-launch-'))
const vault = join(scratch, 'vault')
const userData = join(scratch, 'userData')
const title = 'Present launch fixture'
const outline = join(vault, 'present-launch', 'present-launch-outline.md')
mkdirSync(dirname(outline), { recursive: true })
mkdirSync(userData)
writeFileSync(join(userData, 'config.json'), JSON.stringify({ vaultRoot: vault }))
writeFileSync(outline, [
  '---', 'outline_version: 2', 'title: ' + title,
  'auto_title_slide: false', 'auto_thanks_slide: false', '---', '',
  '## Launch slides', '{id=launch-section}', '',
  '### Launch first', '{id=launch-first}', '', '- First slide text', '',
  '### Launch middle', '{id=launch-middle}', '', '- Middle slide text', '',
  '### Launch last', '{id=launch-last}', '', '- Last slide text', ''
].join('\n'))

let app
const role = page => {
  const url = new URL(page.url())
  if (url.searchParams.has('presenter')) return 'presenter'
  if (url.searchParams.has('audience')) return 'audience'
  return 'single'
}
const decks = () => app.windows().filter(page => !page.isClosed() && new URL(page.url()).pathname.endsWith('-present.html'))
async function until(condition, description) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    if (await condition()) return
    await delay(100)
  }
  assert.fail(description + ' (open decks: ' + decks().map(page => page.url()).join(', ') + ')')
}
const activeSlide = (page, id) => page.locator('.slide.active[data-id="' + id + '"]')

try {
  const env = { ...process.env, TW_E2E: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: ['.', '--user-data-dir=' + userData, '--use-mock-keychain'], cwd: repo, env, timeout: 60_000 })
  const editor = await app.firstWindow()
  editor.setDefaultTimeout(30_000)
  await openTalkByTitle(editor, title)
  const titleBar = editor.locator('.workspace-view-titlebar')
  await editor.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Grid', exact: true }).click()
  const middle = editor.locator('.grid-cell').filter({ hasText: 'Launch middle' })
  await middle.click()
  await editor.locator('.grid-cell[data-active="true"]').filter({ hasText: 'Launch middle' }).waitFor()

  // Observe completion of the real launch IPC: the old path creates its audience after the presenter
  // has loaded, so asserting immediately on the first presenter window would miss the regression.
  await runInMain(app, ({ ipcMain }) => {
    const handlers = ipcMain._invokeHandlers
    const present = handlers.get('talk:present')
    globalThis.presentLaunchCount = 0
    handlers.set('talk:present', async (...args) => {
      const result = await present(...args)
      if (result?.success) globalThis.presentLaunchCount++
      return result
    })
  })
  let launches = 0
  const afterLaunch = async () => {
    const expected = ++launches
    await until(async () => (await evaluateMain(app, () => globalThis.presentLaunchCount)) === expected,
      'Exactly one editor launch should finish')
  }
  const nativeTitle = (mode) => evaluateMain(app, ({ BrowserWindow }, mode) =>
    BrowserWindow.getAllWindows().find(win => new URL(win.webContents.getURL()).searchParams.has(mode))?.getTitle(),
  mode)
  const presenterOnly = async id => {
    await afterLaunch()
    assert.deepEqual(decks().map(role), ['presenter'], 'An editor launch opens the presenter only')
    const presenter = decks()[0]
    await activeSlide(presenter, id).waitFor({ state: 'attached' })
    for (const control of ['#twClockBtn', '#presenterNotes', '#nextPreview']) {
      await presenter.locator(control).waitFor({ state: 'visible' })
    }
    assert.equal(await nativeTitle('presenter'), 'TalkWeaver Presenter — Present launch fixture — present-launch')
    assert.equal(await presenter.locator('#presenterTopBar #presenterTitle').isVisible(), false)
    return presenter
  }
  await editor.keyboard.press('F5')
  const presenter = await presenterOnly('launch-section')
  await editor.keyboard.press('Shift+F5')
  assert.equal(await presenterOnly('launch-middle'), presenter, 'From here reuses the presenter')

  await presenter.keyboard.press('F5')
  await until(() => decks().map(role).sort().join(',') === 'audience,presenter', 'F5 in the presenter opens its audience')
  const audience = decks().find(page => role(page) === 'audience')
  await activeSlide(audience, 'launch-middle').waitFor({ state: 'attached' })
  const session = page => new URL(page.url()).searchParams.get('session')
  assert.ok(session(presenter))
  assert.equal(session(presenter), session(audience))
  assert.equal(await nativeTitle('audience'), 'TalkWeaver Audience — present-launch')
  assert.equal(await audience.locator('#presenterNotes').isVisible(), false)
  await presenter.keyboard.press('ArrowRight')
  for (const page of [presenter, audience]) await activeSlide(page, 'launch-last').waitFor({ state: 'attached' })

  const previousSession = session(presenter)
  await showTalkView(editor, 'markdown')
  const source = editor.locator('[data-view="markdown"] .cm-content')
  await source.evaluate(element => {
    const view = element.cmTile.root.view
    const original = 'First slide text'
    const start = view.state.doc.toString().indexOf(original)
    if (start < 0) throw new Error('Missing text in the source editor')
    view.dispatch({ selection: { anchor: start, head: start + original.length }, scrollIntoView: true })
    view.focus()
  })
  const replacement = 'Revised launch slide'
  await editor.keyboard.insertText(replacement)
  await until(() => readFileSync(outline, 'utf8').includes(replacement), 'The Markdown editor saves the revision')
  assert.equal(session(presenter), previousSession, 'Editing leaves the presentation session open')
  await editor.keyboard.press('F5')
  await afterLaunch()
  assert.deepEqual(decks().map(role).sort(), ['audience', 'presenter'], 'Editor F5 keeps exactly one audience')
  assert.ok(decks().includes(presenter) && decks().includes(audience), 'An already-open audience stays in the same window on relaunch')
  for (const page of [presenter, audience]) await activeSlide(page, 'launch-section').waitFor({ state: 'attached' })
  assert.ok(session(presenter))
  assert.notEqual(session(presenter), previousSession, 'The editor starts a fresh presentation session for the revision')
  assert.equal(session(presenter), session(audience), 'Both windows join the refreshed session')
  await presenter.keyboard.press('ArrowRight')
  for (const page of [presenter, audience]) {
    await activeSlide(page, 'launch-first').getByText(replacement, { exact: true }).waitFor({ state: 'attached' })
  }
  assert.deepEqual(decks().map(role).sort(), ['audience', 'presenter'], 'The refreshed audience follows without opening another window')
  await presenter.close()
  await until(() => decks().length === 0, 'The audience should close with its presenter')
  console.log('PASS Editor F5 and Shift+F5 open only the presenter. Presenter F5 opens its audience.')
  console.log('PASS After an edit, editor F5 refreshes the pair in place. Exactly one audience follows the presenter and shows the changed slide.')

  await showTalkView(editor, 'grid')
  await middle.click()
  await editor.locator('.grid-cell[data-active="true"]').filter({ hasText: 'Launch middle' }).waitFor()
  await titleBar.getByRole('button', { name: 'Present', exact: true }).click()
  const fromToolbar = await presenterOnly('launch-middle')
  const startFresh = fromToolbar.getByRole('button', { name: 'Start fresh', exact: true })
  if (await startFresh.isVisible()) await startFresh.click()
  await fromToolbar.locator('#presenterMenuLive').click()
  await fromToolbar.locator('#presenterAudienceApp').click()
  await until(() => decks().map(role).sort().join(',') === 'audience,presenter', 'The presenter Audience button opens its audience')
  await fromToolbar.close()
  await until(() => decks().length === 0, 'The audience should close with its presenter')
  console.log('PASS The presenter toolbar action launches the presenter. Its Audience button opens the audience.')

  const choosePresent = async name => {
    await titleBar.getByRole('button', { name: 'Other ways to present', exact: true }).click()
    await titleBar.getByRole('menuitem', { name }).click()
  }
  await choosePresent(/^Present in single screen from this slide$/)
  await afterLaunch()
  assert.deepEqual(decks().map(role), ['single'], 'Single-screen mode opens one plain presentation')
  const single = decks()[0]
  await activeSlide(single, 'launch-middle').waitFor({ state: 'attached' })
  assert.deepEqual(decks().map(role), ['single'])
  assert.equal(await single.locator('#presenterNotes').isVisible(), false)
  console.log('PASS Present in single screen opens only the plain presentation on the current slide.')
  console.log('Physical displays in this hidden run: ' + await evaluateMain(app, ({ screen }) => screen.getAllDisplays().length))
} finally {
  await app?.close()
  rmSync(scratch, { recursive: true, force: true })
}
