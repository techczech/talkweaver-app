// Hidden Electron smoke for the app-level shortcut and the guarded writer through real preload IPC.
import { evaluateMain } from './lib/main-process-evaluate.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import { ensureFreshBuild } from './lib/ensure-fresh-build.mjs'
import { openTalkByTitle, showTalksBeforeOpening } from './lib/talklist.mjs'

const repo = resolve('.')
await ensureFreshBuild(repo)
const scratch = mkdtempSync(join(tmpdir(), 'tw-in-talk-search-e2e-'))
let app
try {
  const userData = join(scratch, 'userData')
  const vault = join(scratch, 'vault')
  const talk = join(vault, 'garden')
  mkdirSync(userData)
  mkdirSync(talk, { recursive: true })
  writeFileSync(join(userData, 'config.json'), JSON.stringify({ vaultRoot: vault }))
  const file = join(talk, 'garden-outline.md')
  writeFileSync(file, [
    '---', 'outline_version: 2', 'title: Garden search', 'auto_title_slide: false', 'auto_thanks_slide: false', '---',
    '', '### Sowing {id=sowing}', '', '- Set the foxglove seeds on the bench.',
    '', '### Recording {id=recording}', '', '- Record the foxglove count.', ''
  ].join('\n'))

  const fixtureEnv = { ...process.env, TW_E2E: '1' }
  delete fixtureEnv.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: repo, env: fixtureEnv })
  assert.equal(await evaluateMain(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible())), true)
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await showTalksBeforeOpening(page)
  await openTalkByTitle(page, 'Garden search', { view: 'markdown' })
  const guide = page.locator('[data-guide-close]')
  if (await guide.isVisible()) await guide.click()
  const sidebar = page.getByTestId('sidebar-toggle')
  if (await sidebar.getAttribute('aria-pressed') === 'true') await sidebar.click()

  const editor = page.locator('[data-view="markdown"] .cm-content')
  await editor.press('ControlOrMeta+f')
  const panel = page.getByRole('complementary', { name: 'Find in this talk' })
  const query = panel.getByRole('searchbox')
  await query.fill('foxglove')
  await panel.getByText('1 of 2', { exact: true }).waitFor()
  await query.press('ControlOrMeta+g')
  await panel.getByText('2 of 2', { exact: true }).waitFor()
  await page.locator('.talk-search-source-mark', { hasText: 'foxglove' }).waitFor()
  await panel.getByRole('button', { name: 'Replace', exact: true }).click()
  await panel.getByRole('textbox', { name: 'Replacement text' }).fill('hollyhock')
  await panel.getByRole('button', { name: 'Replace match' }).click()
  await page.getByRole('button', { name: 'Notice: Replaced one match.' }).waitFor()
  assert.match(readFileSync(file, 'utf8'), /Record the hollyhock count/)
  assert.match(readFileSync(file, 'utf8'), /Set the foxglove seeds/)
  await page.locator('button[data-toast-action="success"]', { hasText: 'Undo' }).click()
  await page.waitForFunction(async path => {
    const saved = await window.tw.talk.readOutline(path)
    return saved?.includes('Record the foxglove count')
  }, file)
  await query.press('Escape')
  await panel.waitFor({ state: 'detached' })
  await page.keyboard.press('ControlOrMeta+f')
  await query.waitFor()
  assert.equal(await query.inputValue(), 'foxglove')
  assert.deepEqual(errors, [])
  console.log('PASS in-talk search shortcut, exact match, individual replacement and undo through Electron IPC')
} finally {
  await app?.close()
  rmSync(scratch, { recursive: true, force: true })
}
