// Onboarding 0.38.1 ticket 07, in the real app: the Guide button at the foot of the left sidebar opens the
// Guide as the first tab of the right-hand column (and a second click closes it); the Settings switch
// removes the button and the tab; the palette command opens the Guide with the button off; the other
// commands and tabs still work. Progress survives the switch.
import { runInMain } from './lib/main-process-evaluate.mjs'
import { _electron as electron } from 'playwright'
import { openSettingsWindow, closeSettingsWindow } from './lib/settings-window.mjs'
import { ensureFreshBuild } from './lib/ensure-fresh-build.mjs'
import { showSlidesSidebar, ensureTalksMode, openTalkByTitle } from './lib/talklist.mjs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
// Screenshots only when asked for (TW_E2E_SHOTS=<folder>), for the screenshot pass.
const SHOTS = process.env.TW_E2E_SHOTS || ''
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const shot = (page, name) => (SHOTS ? page.screenshot({ path: join(SHOTS, name) }) : Promise.resolve())

const results = []
function record(name, pass, detail) {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

const FIX = ['---', 'title: Guide Fixture', '---', '', '## Opening', '', '### Four stalls', '', 'Bread and cakes at the first stall.', ''].join('\n')
const tempRoot = mkdtempSync(join(tmpdir(), 'tw-e2e-guide-'))
const vault = join(tempRoot, 'vault')
const ud = join(tempRoot, 'userData')
const td = join(vault, 'guide-fixture')
mkdirSync(td, { recursive: true }); mkdirSync(ud, { recursive: true })
writeFileSync(join(td, 'guide-fixture-outline.md'), FIX)
writeFileSync(join(ud, 'config.json'), JSON.stringify({ vaultRoot: vault }, null, 2))

await ensureFreshBuild(REPO)
const app = await electron.launch({ args: ['.', '--user-data-dir=' + ud], cwd: REPO, env: { ...process.env, TW_E2E: '1' } })
const page = await app.firstWindow()
await page.waitForLoadState('domcontentloaded')

const button = page.locator('[data-guide-button]')
const expectedTabs = 'inspector,talk,guide,research,find'
const tabNames = async (target = page) => (await target.locator('[data-right-column-tabs] [data-rc-tab]')
  .evaluateAll(els => els.map(el => el.getAttribute('data-rc-tab')))).join(',')
async function openFind(target) {
  await target.evaluate(() => window.dispatchEvent(new CustomEvent('tw-workspace-command', { detail: 'find-icons' })))
  await target.locator('[data-find-panel="icons"]').waitFor()
}
async function gone(selector, timeout = 3000) {
  try { await page.waitForSelector(selector, { state: 'detached', timeout }); return true } catch { return false }
}

try {
  await openTalkByTitle(page, 'Guide Fixture')
  await page.waitForSelector('.cm-content', { timeout: 8000 })

  await openFind(page)
  await page.getByRole('tab', { name: 'Slide', exact: true }).click()
  await button.waitFor({ timeout: 5000 })
  record('the Slides footer has a closed Guide button',
    await page.locator('[data-sidebar][data-slides-mode]').locator(button).isVisible() &&
    /^Guide$/.test((await button.innerText()).trim()) && (await tabNames()) === expectedTabs)
  await ensureTalksMode(page)
  record('the Talks footer has both Add vault… and Guide',
    (await page.locator('[data-add-vault]').count()) === 1 && await button.isVisible())
  await showSlidesSidebar(page)

  await button.click()
  await page.waitForSelector('[data-guide]', { timeout: 4000 })
  record('click the button: the Guide opens in the right panel', (await tabNames()) === expectedTabs && (await page.locator('[data-rc-tab="guide"].rc-tab--on').count()) === 1, await tabNames())
  record('the button reads "Guide open" while the tab is up', /Guide\s*open/.test((await button.innerText()).replace(/\s+/g, ' ')))
  const steps = await page.locator('[data-guide-step]').evaluateAll((els) => els.map((e) => e.getAttribute('data-guide-step') + ':' + e.getAttribute('data-done')))
  record('First steps shows three steps, a talk exists but only in the one vault, so step 1 is ticked and step 2 too', steps.join(',') === 'own-vault:true,first-talk:true,example-talk:false', steps.join(','))

  await page.getByRole('tab', { name: 'Slide', exact: true }).click()
  await page.locator('.tw-inspector').waitFor()
  record('the Slide tab shows the slide controls and the Guide stays available',
    await gone('[data-guide]') && await page.locator('[data-rc-tab="guide"] button[data-guide-close]').count() === 1)
  await page.locator('[data-rc-tab="guide"] button').first().click()
  record('Guide tab again: the Guide shows', (await page.locator('[data-guide]').count()) === 1)

  await page.locator('[data-guide-segment="how"]').click()
  record('the segments switch (How it works selected)', (await page.locator('[data-guide-slot="how-it-works"]').count()) === 1)

  await button.click()
  record('click the button again: the Guide closes and the sidebar keeps its other tabs', await gone('[data-guide]') && (await tabNames()) === expectedTabs && !/open/.test(await button.innerText()))

  // Settings → Get started: the switch.
  // A hidden thumbnail window can open at the same time as Settings. Force that ordering
  // so the shared driver must identify Settings rather than taking the first window event.
  const press = page.keyboard.press.bind(page.keyboard)
  page.keyboard.press = async (...args) => {
    if (args[0] === 'ControlOrMeta+,') await runInMain(app, ({ BrowserWindow }) => {
      const unrelated = new BrowserWindow({ show: false, title: 'settings-driver-distractor' })
      void unrelated.loadURL('data:text/html,<title>settings-driver-distractor</title>')
    })
    return press(...args)
  }
  let settings
  try { settings = await openSettingsWindow(app, page, 'general') }
  finally {
    page.keyboard.press = press
    await runInMain(app, ({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) if (win.getTitle() === 'settings-driver-distractor') win.destroy()
    })
  }
  await settings.waitForSelector('[data-key="general.guideButton"] [role="switch"]', { timeout: 4000 })
  const switchEl = settings.locator('[data-key="general.guideButton"] [role="switch"]')
  const first = await settings.evaluate(() => document.querySelector('.bsw-root')?.getAttribute('data-section'))
  record('Settings: General holds the Guide switch, on by default', first === 'general' && (await switchEl.getAttribute('aria-checked')) === 'true')
  await switchEl.click()
  await settings.waitForSelector('[data-key="general.guideButton"] [role="switch"][aria-checked="false"]', { timeout: 3000 })
  const change = await settings.evaluate(async () => (await window.bridleSettings.view()).state.changes.find((entry) => entry.key === 'general.guideButton' && entry.from === true && entry.to === false))
  record('switch off: Settings records the Guide preference change', Boolean(change))
  await closeSettingsWindow(app)
  record('switch off: the sidebar has no Guide button and the config keeps the choice', await gone('[data-guide-button]') && JSON.parse(readFileSync(join(ud, 'settings.json'), 'utf8')).settings['general.guideButton'] === false)

  // The palette opens it anyway, for this session.
  await page.evaluate(() => window.dispatchEvent(new Event('tw-guide-open')))
  await page.waitForSelector('[data-guide]', { timeout: 3000 }).catch(() => {})
  record('"Get started: open the Guide" opens the tab with the button off (still no button)', (await page.locator('[data-guide]').count()) === 1 && (await page.locator('[data-guide-button]').count()) === 0)

  // And the other one brings the button back.
  await page.evaluate(() => window.dispatchEvent(new Event('tw-guide-show-button')))
  await page.waitForSelector('[data-guide-button]', { timeout: 3000 }).catch(() => {})
  record('"Get started: show the Guide button" brings the button back (reading "Guide open", the tab being up)', (await page.locator('[data-guide-button]').count()) === 1 && /open/.test(await button.innerText()))

  // First launch shows examples without opening a talk. The third step ticks when one is picked.
  for (const buttonOn of [true, false]) {
    const dir = realpathSync(mkdtempSync(join(tempRoot, 'first-')))
    const home = join(dir, 'home'); const userData = join(dir, 'userData')
    mkdirSync(join(home, 'Documents'), { recursive: true }); mkdirSync(userData, { recursive: true })
    writeFileSync(join(userData, 'config.json'), JSON.stringify(buttonOn ? {} : { guideButtonVisible: false }, null, 2))
    const second = await electron.launch({ args: ['.', '--user-data-dir=' + userData], cwd: REPO, env: { ...process.env, TW_E2E: '1', TW_E2E_HOME: home } })
    try {
      const p2 = await second.firstWindow()
      await p2.waitForLoadState('domcontentloaded')
      await runInMain(second, ({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.setSize(1440, 900) })
      await p2.getByRole('region', { name: 'Vault Explorer', exact: true })
        .getByRole('button', { name: /Open examples$/ }).click()
      if (buttonOn) {
        await p2.locator('[data-vault-header][data-vault-example="true"]').waitFor({ timeout: 15000 })
        await p2.waitForSelector('[data-guide]', { timeout: 8000 })
        const guideTab = p2.locator('[data-rc-tab="guide"]')
        const autoOpened = await guideTab.evaluate(tab => tab.classList.contains('rc-tab--on'))
        record('Open examples shows the Guide and leaves the talk step unticked',
          (await p2.getByTitle('Talk menu', { exact: true }).count()) === 0 &&
          await p2.locator('[data-guide-step="example-talk"]').getAttribute('data-done') === 'false')
        await openTalkByTitle(p2, 'The Saturday market', { editable: false })
        await openFind(p2)
        await guideTab.getByRole('button', { name: 'Guide', exact: true }).click()
        const names = await tabNames(p2)
        await p2.waitForSelector('[data-guide-step="example-talk"][data-done="true"]', { timeout: 8000 }).catch(() => {})
        const done = await p2.locator('[data-guide-step]').evaluateAll((els) => els.map((e) => e.getAttribute('data-done')))
        record('choosing an example talk ticks its step and keeps the Guide in the right sidebar', autoOpened && names === expectedTabs && done.join(',') === 'false,false,true', `${names} ${done}`)
        await shot(p2, 'guide-example-open.png')
        record('the progress is kept in app config, outside the vault', JSON.parse(readFileSync(join(userData, 'config.json'), 'utf8')).guideProgress?.exampleTalkOpened === true)
      } else {
        const explorer = p2.getByRole('region', { name: 'Vault Explorer', exact: true })
        await explorer.getByRole('group', { name: 'Talks in folder', exact: true })
          .getByRole('button', { name: 'The Saturday market', exact: true }).waitFor({ timeout: 15000 })
        record('with the Guide switched off, Open examples shows the example vault in Explorer',
          (await p2.locator('[data-guide]').count()) === 0 && (await p2.locator('[data-guide-button]').count()) === 0 &&
          (await p2.getByTitle('Talk menu', { exact: true }).count()) === 0)
      }
    } finally {
      await second.close()
    }
  }
} catch (e) {
  record('guide harness completed without throwing', false, String(e && e.stack ? e.stack : e))
} finally {
  const failed = results.filter((r) => !r.pass)
  console.log(`\n=== GUIDE SUMMARY: ${results.length - failed.length}/${results.length} passed ===`)
  await app.close()
  rmSync(tempRoot, { recursive: true, force: true })
  process.exit(failed.length === 0 ? 0 : 1)
}
