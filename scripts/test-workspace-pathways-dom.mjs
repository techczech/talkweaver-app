import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { buildPerSlideProjections } from '../compiler/scripts/lib/10-projections.mjs'
import { prepareSource } from '../compiler/scripts/lib/08-source-adapters.mjs'
import { iconSvg, normalizeIconOverrideKey } from '../compiler/scripts/lib/05-icons.mjs'
import { macWindowChromeFallback } from '../src/shared/window-chrome.ts'

const scratch = mkdtempSync(join(tmpdir(), 'tw-workspace-pathways-'))
const look = process.argv.includes('--look')
const searchShot = process.env.TW_SIDEBAR_SEARCH_SHOT
const navigationShots = process.env.TW_EDITOR_NAV_SHOTS
const tableShots = process.env.TW_TABLE_TOOLBAR_SHOTS
const tableOnly = process.argv.includes('--table-only')
let browser
try {
  await build({
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import './src/renderer/src/lib/appTheme.ts'
import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './src/renderer/src/App.tsx'
import WindowChrome from './src/renderer/src/components/WindowChrome.tsx'
import { installMock } from './src/renderer/src/tw-mock.ts'
import { setOverride } from './src/renderer/src/keymap/store.ts'
import './src/renderer/src/styles.css'
import './src/renderer/src/lighttable.css'
import './src/renderer/src/talklist-vaults.css'
import './src/renderer/src/vault-sheet.css'
import './src/renderer/src/guide.css'
import './src/renderer/src/conflict-compare.css'
import './src/renderer/src/image-drawer.css'
import './src/renderer/src/update-notices.css'

installMock()
window.setPresentShortcut = () => setOverride('present-from-here', 'F6')
const menuListeners = new Set()
window.tw.app.onRunCommand = callback => {
  menuListeners.add(callback)
  return () => menuListeners.delete(callback)
}
window.runMenuCommand = id => menuListeners.forEach(listener => listener(id))
window.twMacInset = true
const root = '/mock/vault'
const gridCommandsFixture = new URLSearchParams(location.search).has('vault-grid-commands')
const navigationFixture = gridCommandsFixture || new URLSearchParams(location.search).has('editor-navigation')
const folder = navigationFixture ? '/Projects/Field notes' : ''
const tableFixture = new URLSearchParams(location.search).has('table-toolbar')
const title = tableFixture ? 'Garden notes' : 'Field notes from the garden: a very long talk title about documenting experiments for next spring'
const talks = [title, 'Seed catalogue'].map((name, i) => ({
  name, title: name, slug: 'garden-' + i, vaultId: 'mock-vault', path: root + folder + '/garden-' + i,
  outlinePath: root + folder + '/garden-' + i + '/garden-' + i + '-outline.md'
}))
const titles = ['Preparing the beds', 'Planting the seedlings', 'Counting the harvest']
const ids = ['beds', 'seedlings', 'harvest']
if (gridCommandsFixture) {
  titles.push('Sorting seed packets', 'Labelling the seed boxes')
  ids.push('packets', 'boxes')
}
const slides = titles.map((title, i) => ({
  title, nav_title: title, slide_id: ids[i],
  role: 'content', source_line: 9 + i * 4, render_hash: title, content_hash: title,
  source_markdown: '### ' + title + ' {id=' + ids[i] + '}'
}))
const fixture = new URLSearchParams(location.search)
const searchFixture = fixture.has('sidebar-search')
const entryFixture = fixture.has('entry-slide') || navigationFixture
if (entryFixture) slides.unshift(
  { title, nav_title: title, slide_id: 'deck-title', role: 'title', render_hash: 'title' },
  { title: 'Welcome', nav_title: 'Welcome', slide_id: 'welcome', role: 'section-title', source_line: 8, render_hash: 'welcome' }
)
const fixtureSource = ['---', 'outline_version: 2', 'title: Garden notes',
  'auto_title_slide: ' + entryFixture, 'auto_thanks_slide: false', '---', '',
  entryFixture ? '## Welcome {id=welcome}' : '## Garden {id=garden}',
  ...slides.slice(entryFixture ? 2 : 0).flatMap((row, i) => ['### ' + row.title + ' {id=' + row.slide_id + '}', '',
    searchFixture ? ['- Loosen compacted soil', '- Water the trays', '![Beans](harvest-photo.png)'][i] : '- Garden notes', '']),
  ...(tableFixture
    ? ['| Crop | Count | Open |', '| --- | ---: | --- |', '| Beans | 12 | Monday |', '| Peas | 8 | **Tuesday** or Friday |']
    : ['| Crop | Count |', '| --- | --- |', '| Beans | 12 |']), ''
].join('\\n')
const source = tableFixture ? fixtureSource
  .replace(/ ({id=[^}]+})/g, '\\n$1')
  .replace('{id=harvest}\\n\\n- Garden notes', '{id=harvest}{table}') : fixtureSource
const sets = [
  { id: 'short', name: 'Short version', slideIds: ['harvest','beds'] },
  { id: 'volunteers', name: 'For volunteers', slideIds: ['seedlings'] },
  { id: 'empty', name: 'Empty draft', slideIds: [] },
  { id: 'long', name: 'For new members who have not seen the plots yet', slideIds: ['seedlings'] }
]
const snapshot = paths => ({
  slides, pathways: paths.map(p => ({ ...p, present: p.slideIds.map(id => slides.find(row => row.slide_id === id)), missing: [] }))
})
const noop = () => () => {}
Object.assign(window.tw.vault, {
  list: async () => [{ id: 'mock-vault', root, open: true, order: 0, name: 'Garden talks', baseName: 'Garden talks', initial: 'G', service: 'Local', color: '#0f766e' }],
  listTalks: async () => talks,
  listFolders: async () => navigationFixture ? ['Projects', 'Projects/Field notes'] : [],
  galleryCatalogue: async () => ({ rootGeneration: 1 }),
  galleryTalk: async (_vaultId, relative) => talks.find(talk => talk.outlinePath === root + '/' + relative) ?? null,
  galleryClaim: async () => ({ ok: true }),
  gallerySettle: async () => ({ ok: true })
})
window.fixtureOutline = source
window.tw.windows = {
  ...window.tw.windows,
  takeOpenRequest: async () => navigationFixture ? null : ({ kind: 'talk', outlinePath: talks[0].outlinePath }),
  onOpenSlide: callback => {
    window.openSlideInCurrentWindow = index => callback({ outlinePath: talks[0].outlinePath, slide: { index } })
    return () => { delete window.openSlideInCurrentWindow }
  },
  claimTalk: async () => ({ ok: true })
}
const outlineOf = path => {
  const indexedTitle = navigationFixture && talks.find(talk => talk.outlinePath === path)?.title
  return indexedTitle ? source.replace('title: Garden notes', 'title: ' + JSON.stringify(indexedTitle)) : source
}
Object.assign(window.tw.talk, {
  readOutline: async path => outlineOf(path),
  outlineDiskVersion: async path => ({ text: outlineOf(path), hash: 'fixture' }),
  compile: async () => slides,
  thumbnails: async () => navigationFixture ? Object.fromEntries(slides.map(row => [row.render_hash,
    'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="#f1f8f6"/><circle cx="298" cy="118" r="62" fill="#0f766e"/><text x="20" y="60" fill="#113e3a" font-size="13" font-family="sans-serif">' + row.title.slice(0, 30) + '</text></svg>')
  ])) : null,
  present: async (...args) => { window.presented = args; return { success: true } }
})
if (gridCommandsFixture) {
  Object.defineProperty(navigator, 'clipboard', { value: {
    writeText: async text => { window.copiedSlide = text }
  } })
  window.tw.scratchpad.setAside = async inputs => { window.setAsideSlides = inputs; return { ok: true } }
  window.tw.talk.writeOutline = async (_path, text) => {
    window.savedOutline = text
    return { ok: true, content: text }
  }
  window.tw.talk.compile = async (_path, text) => slides.filter(row =>
    row.slide_id === 'deck-title' || text.includes('{id=' + row.slide_id + '}'))
}
const previewDocument = '<style>body{margin:0;background:#f1f8f6;color:#113e3a;font:600 5.8vw system-ui}article{display:none;margin:10%;max-width:80%}article:target,body:not(:has(:target)) article:first-of-type{display:block}</style>'
  + slides.map(row => '<article id="' + row.slide_id + '">' + row.title + '</article>').join('')
window.tw.slide.renderPreview = async (_path, _source, _surface, target) => {
  const document = navigationFixture ? 'data:text/html,' + encodeURIComponent(previewDocument) : 'about:blank'
  return target?.slideId ? document + '#' + encodeURIComponent(target.slideId) : document
}
window.tw.pathways = {
  read: async path => snapshot(path === talks[0].outlinePath ? sets : []),
  onChanged: noop,
  present: async (...args) => { window.dockPresented = args; return { success: true } }
}
window.openEmptyTalk = () => window.dispatchEvent(new CustomEvent('tw-open-pathways', {detail: talks[1]}))
createRoot(document.getElementById('root')).render(<WindowChrome><App /></WindowChrome>)
` },
    bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
    loader: { '.svg': 'dataurl', '.woff2': 'dataurl' },
    define: { __TW_SECURITY_TEST__: 'false', 'import.meta.env.DEV': 'false' },
    outfile: join(scratch, 'fixture.js')
  })
  const html = join(scratch, 'fixture.html')
  writeFileSync(html, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>')
  browser = await chromium.launch({ headless: true })
  if (!tableOnly) {
    const variants = navigationShots
      ? [[820, 600, 'light'], [820, 600, 'dark'], [1000, 631, 'light'], [1000, 631, 'dark'], [1440, 900, 'light'], [1440, 900, 'dark']]
      : [[1000, 631, 'light'], [1440, 900, 'light']]
    if (navigationShots) mkdirSync(navigationShots, { recursive: true })
    for (const [width, height, theme] of variants) {
      const navigationPage = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce', colorScheme: theme })
      navigationPage.setDefaultTimeout(12000)
      await navigationPage.route(/^https?:/, route => route.abort())
      await navigationPage.goto(pathToFileURL(html).href + '?editor-navigation')
      await checkEditorNavigation(navigationPage, `${width}x${height}-${theme}`)
      await navigationPage.close()
    }

    const gridCommands = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
    gridCommands.setDefaultTimeout(12000)
    await gridCommands.route(/^https?:/, route => route.abort())
    await gridCommands.goto(pathToFileURL(html).href + '?vault-grid-commands')
    await checkVaultGridCommands(gridCommands)
    await gridCommands.close()
  }

  if (!process.argv.includes('--navigation-look')) {
    await checkTableCommands(browser, html)
    if (!tableOnly) await checkWorkspacePathways(browser, html)
  }
  if (tableShots) {
    mkdirSync(tableShots, { recursive: true })
    for (const [width, height] of [[1440, 900], [1000, 631]]) {
      for (const theme of ['light', 'dark']) await captureTableToolbar(browser, html, width, height, theme)
    }
  }
} finally {
  await browser?.close()
  rmSync(scratch, { recursive: true, force: true })
}

async function openTableFixture(browser, html, { width, height, theme, closeSidebar = false }) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce', colorScheme: theme })
  page.setDefaultTimeout(12000)
  await page.route(/^https?:/, route => route.abort())
  await page.exposeFunction('renderTableIcon', key => iconSvg(normalizeIconOverrideKey(key) ?? ''))
  let revision = 0
  await page.exposeFunction('compileTableFixture', async (text, surface) => {
    const model = await prepareSource('table-toolbar-fixture.md', text, 'Garden notes', undefined, undefined,
      { projectionsOnly: surface === 'rows' })
    if (surface === 'rows') return buildPerSlideProjections(model, 'garden-0')
    const file = join(scratch, `table-preview-${width}-${height}-${theme}-${++revision}.html`)
    writeFileSync(file, model.fullHtml)
    return pathToFileURL(file).href
  })
  await page.goto(pathToFileURL(html).href + '?table-toolbar')
  await page.evaluate(() => {
    window.savedOutline = window.fixtureOutline
    window.tw.talk.writeOutline = async (_path, text) => {
      window.savedOutline = text
      return { ok: true, content: text }
    }
    window.tw.talk.compile = async (_path, text) => window.compileTableFixture(text ?? window.fixtureOutline, 'rows')
    window.tw.slide.renderPreview = async (_path, text) => window.compileTableFixture(text, 'preview')
    window.tw.icons = { names: async () => ['lucide:flame'], svg: window.renderTableIcon, search: async () => [] }
  })
  await page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Outline', exact: true }).click()
  if (closeSidebar) {
    const sidebar = page.getByTestId('sidebar-toggle')
    if (await sidebar.getAttribute('aria-pressed') === 'true') await sidebar.click()
    assert.equal(await sidebar.getAttribute('aria-pressed'), 'false')
  }
  await page.locator('[data-view="outline"] .tw-obj-table tbody td').first().dblclick()
  const toolbar = page.getByRole('group', { name: 'Table editing', exact: true })
  const table = toolbar.getByRole('group', { name: 'This table', exact: true })
  const cell = toolbar.getByRole('group', { name: 'This cell', exact: true })
  const area = (row, column) => page.locator(`.tge textarea[data-row="${row}"][data-column="${column}"]`)
  const chooseHeaders = mode => table.getByRole('button', { name: mode, exact: true }).click()
  const openMenu = async label => {
    await toolbar.getByRole('button', { name: new RegExp(`^${label}(?::|$)`) }).click()
    const menu = toolbar.getByRole('menu', { name: label, exact: true })
    await menu.waitFor()
    return menu
  }
  const pick = async (label, name, role = 'menuitem') => {
    await (await openMenu(label)).getByRole(role, { name, exact: true }).click()
  }
  return { page, toolbar, area, chooseHeaders, openMenu, pick }
}

async function checkTableCommands(browser, html) {
  const { page, toolbar, area, chooseHeaders, openMenu, pick } = await openTableFixture(browser, html,
    { width: 1000, height: 631, theme: 'light', closeSidebar: true })
  const original = await page.evaluate(() => window.fixtureOutline)
  const saved = () => page.evaluate(() => window.savedOutline)
  const expectSaved = async text => {
    try {
      await page.waitForFunction(value => window.savedOutline === value, text)
    } catch {
      const note = await page.locator('.oe-parse-note:visible').allTextContents()
      assert.equal(await saved(), text, `Unexpected saved outline. ${note.join(' ')}`)
    }
  }
  const snapshots = [original]
  const edit = async (outline, action) => {
    await action()
    await expectSaved(outline)
    snapshots.push(outline)
    await toolbar.waitFor()
  }
  const cell = toolbar.getByRole('group', { name: 'This cell', exact: true })
  const firstBodyCell = area(1, 0)
  await firstBodyCell.press('End')
  const rowMenu = await openMenu('Row')
  await rowMenu.getByRole('menuitem', { name: 'Insert above', exact: true }).focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  assert.equal(await rowMenu.getByRole('menuitem', { name: 'Move up', exact: true })
    .evaluate(el => el === document.activeElement), true, 'arrows move focus within the open menu')
  await page.keyboard.type('im')
  assert.equal(await rowMenu.isVisible(), true, 'typing does not choose a menu action')
  assert.equal(await page.locator('.tge tr').count(), 3)
  assert.equal(await saved(), original)
  await page.keyboard.press('Enter')
  await page.getByRole('status').filter({ hasText: 'This row cannot be moved' }).waitFor()
  await page.keyboard.type('im')
  assert.equal(await firstBodyCell.inputValue(), 'Beansim', 'typing after a refused move edits the active cell')
  assert.equal(await page.locator('.tge tr').count(), 3, 'typing did not insert or move a row')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  assert.equal(await firstBodyCell.inputValue(), 'Beans')
  assert.equal(await saved(), original)
  const header = area(0, 0)
  await header.focus()
  await edit(original.replace('{id=harvest}{table}', '{id=harvest}{table}{headers=both}'),
    () => chooseHeaders('Both'))
  assert.equal(await page.locator('.tge th[scope="col"]').count(), 3)
  assert.equal(await page.locator('.tge th[scope="row"]').count(), 2)
  assert.equal(await header.evaluate(el => el === document.activeElement), true, 'Changing headers keeps the selected cell')
  const pickFlame = async () => {
    await page.locator('[data-plain-icon-picker] [data-icon-key="lucide:flame"]').first().click()
  }
  await edit((await saved()).replace('| Crop |', '| {icon=lucide:flame} Crop |'), async () => {
    await cell.getByRole('button', { name: 'Icon', exact: true }).click()
    await pickFlame()
  })
  await area(1, 1).focus()
  await (await openMenu('Align')).getByRole('menuitemradio', { name: 'Right', checked: true }).click()
  assert.equal(await area(1, 1).evaluate(el => el === document.activeElement), true, 'choosing the current alignment keeps cell focus')
  await edit((await saved()).replace('| Beans | 12 |', '| Beans | {icon=check} 12 |'),
    () => cell.getByRole('button', { name: 'Tick', exact: true }).click())
  await area(1, 2).focus()
  await edit((await saved()).replace('| Monday |', '| **Monday** |'),
    () => cell.getByRole('button', { name: 'Bold', exact: true }).click())
  await edit((await saved()).replace('| **Monday** |', '| **Monday** {mark=column} |'),
    () => pick('Shade', 'Column', 'menuitemcheckbox'))
  await (await openMenu('Shade')).getByRole('menuitemcheckbox', { name: 'Column', checked: true }).waitFor()
  await page.keyboard.press('Escape')
  await edit((await saved()).replace('| Peas |', '|  |  |  |\n| Peas |'),
    () => pick('Row', 'Insert below'))
  assert.equal(await area(2, 2).evaluate(el => el === document.activeElement), true, 'Insert selects the new row')
  await edit((await saved()).replace('|  |  |  |\n| Peas | 8 | **Tuesday** or Friday |',
    '|  Peas|  8|  **Tuesday** or Friday|\n|  |  |  |'),
    () => pick('Row', 'Move down'))

  await area(2, 2).focus()
  await cell.getByRole('button', { name: 'Bold', exact: true }).click()
  await page.getByRole('status').filter({ hasText: 'this command cannot wrap safely' }).waitFor()
  assert.equal(await saved(), snapshots.at(-1))
  const compiled = await browser.newPage()
  await compiled.route(/^https?:/, route => route.abort())
  const slideTable = compiled.locator('section.slide[data-id="harvest"] table.slide-table')
  const compile = async text => {
    await compiled.setContent((await prepareSource('table-toolbar-fixture.md', text, 'Garden notes')).fullHtml)
    await slideTable.waitFor({ state: 'attached' })
  }
  await compile(snapshots.at(-1))
  assert.equal(await slideTable.locator('th[scope="row"]').count(), 3)
  assert.equal(await slideTable.locator('.table-shaded').count(), 4)
  assert.equal(await slideTable.locator('[data-table-icon="lucide:flame"], [data-table-icon="check"]').count(), 2)
  assert.equal(await slideTable.locator('strong').filter({ hasText: 'Monday' }).count(), 1)

  for (const snapshot of snapshots.slice(0, -1).reverse()) {
    await area(1, 0).focus()
    await page.keyboard.press('ControlOrMeta+z')
    await expectSaved(snapshot)
  }
  await area(1, 0).press('ControlOrMeta+k')
  const actions = page.locator('[data-actions-here]')
  await actions.getByRole('option', { name: /Bold table cell/ }).waitFor()
  await page.keyboard.press('Escape')
  await pick('Row', 'Delete row…')
  const deletion = page.getByRole('dialog', { name: 'Delete this row?' })
  await deletion.getByRole('button', { name: 'Cancel' }).click()
  await page.waitForFunction(() => document.activeElement?.matches('.tge textarea[data-row="1"][data-column="0"]'))
  assert.equal(await saved(), original)
  await pick('Row', 'Delete row…')
  await deletion.getByRole('button', { name: 'Delete row', exact: true }).click()
  await expectSaved(original.replace('| Beans | 12 | Monday |\n', ''))
  await area(1, 0).press('ControlOrMeta+z')
  await expectSaved(original)
  await page.locator('.oe-done').click()
  await compile(await saved())
  const tableShape = node => [...node.rows].map(row => [...row.cells].map(td =>
    [td.tagName, td.scope, td.textContent.trim(), td.className.replace(' sel', '')]))
  assert.deepEqual(await page.locator('table.tw-obj-table').evaluate(tableShape), await slideTable.evaluate(tableShape))
  console.log('PASS table toolbar with sidebar closed: seven edits, inline refusal, seven undos, and matching slide')
  await compiled.close()
  await page.close()
}

async function captureTableToolbar(browser, html, width, height, theme) {
  const { page, toolbar, area, chooseHeaders, pick } = await openTableFixture(browser, html,
    { width, height, theme })
  const cell = toolbar.getByRole('group', { name: 'This cell', exact: true })
  await chooseHeaders('Both')
  await page.locator('.tge th[scope="row"]').first().waitFor()
  await area(0, 0).press('ControlOrMeta+i')
  await page.locator('[data-plain-icon-picker] [data-icon-key="lucide:flame"]').first().click()
  await page.locator('.tge [data-table-icon="lucide:flame"] svg').waitFor({ state: 'attached' })
  await area(1, 1).focus()
  await cell.getByRole('button', { name: 'Tick', exact: true }).click()
  await page.locator('.tge [data-table-icon="check"] svg').waitFor({ state: 'attached' })
  await area(1, 2).focus()
  await cell.getByRole('button', { name: 'Bold', exact: true }).click()
  await page.locator('.tge strong').filter({ hasText: 'Monday' }).waitFor({ state: 'attached' })
  await pick('Shade', 'Column', 'menuitemcheckbox')
  await page.locator('.tge th.table-shaded').waitFor()
  const preview = page.frameLocator('iframe[title="Inspector live preview"]')
  await preview.locator('section.slide.active[data-id="harvest"] .table-shaded').first().waitFor()
  const inspector = page.locator('.tw-inspector')
  await inspector.locator('.tw-right-adjust').getByRole('button', { name: /^Table\b/ }).click()
  await inspector.locator('[data-section="table"]').getByRole('group', { name: 'Empty cells' }).waitFor()
  await page.locator('[data-view="outline"] .tw-obj-table tbody td').first().dblclick()
  assert.equal(await toolbar.getByRole('button', { name: 'Both', exact: true, pressed: true }).isVisible(), true,
    'the header choice stays a one-click control at this width')
  await area(0, 2).focus()
  await toolbar.evaluate(el => el.parentElement.closest('.oe').scrollIntoView({ block: 'center' }))
  const geometry = await toolbar.evaluate(el => ({
    width: el.clientWidth,
    scrollWidth: el.scrollWidth,
    top: el.getBoundingClientRect().top,
    gridBottom: el.parentElement.querySelector('table').getBoundingClientRect().bottom,
  }))
  assert.ok(geometry.scrollWidth <= geometry.width, 'every toolbar control fits inside the card')
  assert.ok(geometry.top >= 0 && geometry.gridBottom <= height, 'toolbar and grid fit on screen together')
  await page.screenshot({ path: join(tableShots, `table-toolbar-${width}x${height}-${theme}.png`) })
  await page.close()
}

async function checkWorkspacePathways(browser, html) {
  const entryPage = await browser.newPage({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' })
  await entryPage.route(/^https?:/, route => route.abort())
  await entryPage.goto(pathToFileURL(html).href + '?entry-slide')
  await checkEntrySlide(entryPage)
  await entryPage.close()

  const searchPage = await browser.newPage({ viewport: { width: 1000, height: 631 }, reducedMotion: 'reduce' })
  await searchPage.route(/^https?:/, route => route.abort())
  await searchPage.addInitScript(() => {
    localStorage.setItem('tw-right-tab', 'talk')
    localStorage.setItem('tw-scratchpad-layout-v1', JSON.stringify({ mode: 'docked', restore: 'docked' }))
  })
  await searchPage.goto(pathToFileURL(html).href + '?sidebar-search')
  await checkSidebarSearch(searchPage)
  await searchPage.close()

  const page = await browser.newPage({ viewport: { width: 1000, height: 631 }, reducedMotion: 'reduce' })
  await page.route(/^https?:/, route => route.abort())
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', error => { errors.push(error.message); console.error(error) })
  await page.goto(pathToFileURL(html).href)

  const titleBar = page.locator('.workspace-view-titlebar')
  const titleMenu = titleBar.getByTitle('Talk menu', { exact: true })
  const switcher = titleBar.locator('.workspace-pathway-switch > div > button')
  const dock = page.locator('[data-pathway-dock]')
  const vault = titleBar.getByRole('button', { name: 'Vault', exact: true })
  const pathways = titleBar.getByRole('button', { name: 'Pathways', exact: true })
  const view = name => page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name, exact: true })
  const selectPath = async name => {
    await switcher.click()
    await page.getByRole('menuitemradio', { name, exact: true }).click()
    await switcher.getByText(name, { exact: true }).waitFor()
  }
  const grid = page.locator('[data-view="grid"]')
  const indices = () => grid.locator('.grid-cell').evaluateAll(cells => cells.map(cell => Number(cell.dataset.slideIndex)))
  const waitForGrid = numbers => page.waitForFunction(expected => [...document.querySelectorAll('.grid-cell')].map(cell => cell.dataset.slideIndex).join(',') === expected.join(','), numbers)
  const slideCrumb = page.locator('.workspace-slide-crumb')
  const activateSidebar = async () => {
    const expand = page.getByRole('button', { name: 'Show sidebar', exact: true })
    if (await expand.isVisible()) await expand.click()
  }

  await switcher.getByText('Full talk').waitFor()
  await activateSidebar()
  await view('Outline').click()
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  const tableCell = page.locator('[data-view="outline"] .tw-obj-table tbody td').first()
  await tableCell.waitFor()
  const contrast = await tableCell.evaluate(cell => {
    const luminance = colour => {
      const [red, green, blue] = colour.match(/\d+/g).slice(0, 3).map(Number).map(channel => {
        const srgb = channel / 255
        return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
      })
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue
    }
    const ink = luminance(getComputedStyle(cell).color)
    const fill = luminance(getComputedStyle(cell.closest('.tw-obj-body')).backgroundColor)
    return (Math.max(ink, fill) + 0.05) / (Math.min(ink, fill) + 0.05)
  })
  const insert = page.locator('[data-sidebar] .tw-structure-insert-trigger').first()
  await insert.waitFor()
  const insertSize = await insert.evaluate(button => ({
    font: getComputedStyle(button.querySelector('span')).fontSize,
    height: getComputedStyle(button).height,
    labelHeight: button.querySelector('span').getBoundingClientRect().height
  }))
  console.log(`Outline dark table contrast ${contrast.toFixed(2)}:1, Insert here ${insertSize.font} in ${insertSize.height}`)
  assert.ok(contrast >= 4.5, 'dark Outline table body text meets 4.5:1')
  assert.deepEqual(insertSize, { font: '11px', height: '14px', labelHeight: 11 })
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
  await pathways.click()
  await page.locator('[data-sidebar] [data-pathway-dock]').waitFor()
  assert.equal(await pathways.getAttribute('aria-pressed'), 'true')
  assert.equal(await dock.getByRole('combobox', { name: 'Pathway' }).inputValue(), '')
  await dock.getByRole('combobox', { name: 'Pathway' }).selectOption('volunteers')
  await switcher.getByText('For volunteers').waitFor()
  await selectPath('Short version')
  assert.equal(await dock.getByRole('combobox', { name: 'Pathway' }).inputValue(), 'short')
  assert.deepEqual(await dock.locator('[data-pathway-row]').evaluateAll(rows => rows.map(row => row.dataset.pathwayRow)), ['harvest', 'beds'])
  assert.deepEqual(await indices(), [0, 1, 2])
  await selectPath('Empty draft')
  await dock.getByText('No slides yet. Drag slides here, or select them in the grid and press Add selected.').waitFor()
  const addSelected = dock.getByRole('button', { name: 'Add selected', exact: true })
  assert.ok(await addSelected.isDisabled())
  const tick = grid.locator('[data-grid-tick]').first()
  await tick.check()
  await addSelected.click()
  const addDialog = page.getByRole('dialog', { name: 'Add to pathway', exact: true })
  await addDialog.getByRole('heading', { name: 'Add 1 slides in talk order' }).waitFor()
  await addDialog.getByRole('button', { name: 'Cancel' }).click()
  await tick.uncheck()
  await dock.locator('button:disabled').filter({ hasText: 'Add selected' }).waitFor()
  await selectPath('Short version')
  await dock.getByRole('button', { name: 'Present this pathway', exact: true }).click()
  await page.waitForFunction(() => window.dockPresented?.[2] === 'short')
  console.log('PASS Pathways tab and title-bar switch agree in both directions, including dock presentation')

  await vault.click()
  await dock.waitFor({ state: 'detached' })
  await waitForGrid([2, 0])
  await page.getByRole('button', { name: 'Slides', exact: true }).click()
  await view('Slide').click()
  await slideCrumb.getByText('Slide 2 of 2', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Previous pathway slide' }).click()
  await slideCrumb.getByText('Slide 1 of 2', { exact: true }).waitFor()
  const otherWays = titleBar.getByRole('button', { name: 'Other ways to present', exact: true })
  const expectPresent = async (action, mode, start) => {
    await page.evaluate(() => { window.presented = null })
    await action()
    await page.waitForFunction(({ mode, start }) =>
      window.presented?.[2] === mode && (window.presented?.[3] ?? null) === start
        && window.presented?.[6]?.pathwayId === 'short', { mode, start })
  }
  const launchItems = [
    ['Presenter view from this slide', '⇧F5', 'presenter', 'harvest'],
    ['Presenter view from the start', 'F5', 'presenter', null],
    ['Present in single screen from this slide', '', 'window', 'harvest'],
    ['Present in single screen from the start', '', 'window', null],
    ['Plan a session with an audience…', '']
  ]
  await otherWays.click()
  const menuItems = titleBar.getByRole('menuitem')
  assert.deepEqual(await menuItems.evaluateAll(items => items.map(item => [
    item.querySelector('span')?.textContent,
    item.querySelector('.toolbar-menu-hint')?.textContent ?? ''
  ])), launchItems.map(([name, chord]) => [name, chord]))
  await page.keyboard.press('Escape')
  await menuItems.first().waitFor({ state: 'hidden' })
  await expectPresent(() => titleBar.getByRole('button', { name: 'Present', exact: true }).click(), 'presenter', 'harvest')
  for (const [name, , mode, start] of launchItems.slice(0, 4)) {
    await expectPresent(async () => {
      await otherWays.click()
      await titleBar.getByRole('menuitem', { name: new RegExp('^' + name) }).click()
    }, mode, start)
  }
  await expectPresent(() => page.keyboard.press('F5'), 'presenter', null)
  await expectPresent(() => page.keyboard.press('Shift+F5'), 'presenter', 'harvest')
  await expectPresent(() => page.evaluate(() => window.runMenuCommand('present-from-here')), 'presenter', 'harvest')
  await page.evaluate(() => window.setPresentShortcut())
  await otherWays.click()
  await titleBar.getByRole('menuitem', { name: 'Presenter view from this slide F6', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await expectPresent(() => page.keyboard.press('F6'), 'presenter', 'harvest')
  await expectPresent(async () => {
    await page.keyboard.press('ControlOrMeta+Shift+KeyP')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    await palette.locator('.command-menu-input').fill('presenter view from this slide')
    await palette.locator('[data-command="present-from-here"]').filter({ hasText: 'F6' }).click()
  }, 'presenter', 'harvest')
  await selectPath('Full talk')
  await view('Grid').click()
  await waitForGrid([0, 1, 2])
  await selectPath('Empty draft')
  await grid.getByText('No slides in this pathway.').waitFor()
  await view('Slide').click()
  await page.getByText('No slides in this pathway.').waitFor()
  console.log('PASS Grid and Slide use pathway order, and toolbar and F5 pass the same pathway to Present')

  await titleMenu.click()
  await page.getByRole('menuitem', { name: /Pathways/ }).click()
  await dock.waitFor()
  await dock.getByRole('button', { name: /^Back to / }).click()
  await dock.waitFor({ state: 'detached' })
  await page.keyboard.press('ControlOrMeta+Alt+KeyP')
  await dock.waitFor()
  await page.keyboard.press('Escape')
  await dock.waitFor({ state: 'detached' })
  await selectPath('Full talk')
  await switcher.click()
  assert.equal(await page.getByRole('menuitemradio', { name: 'Full talk', exact: true }).getAttribute('aria-checked'), 'true')
  await page.getByRole('menuitem', { name: 'Manage pathways…', exact: true }).click()
  await dock.waitFor()
  assert.equal(await pathways.getAttribute('aria-pressed'), 'true')
  console.log('PASS Talk menu, keyboard shortcut and Manage pathways all open the same tab')

  const longPathway = 'For new members who have not seen the plots yet'
  await selectPath(longPathway)
  assert.equal(await switcher.getAttribute('title'), longPathway)
  const titleGeometry = await titleBar.evaluate(bar => {
    const box = node => node.getBoundingClientRect()
    const title = bar.querySelector('.editor-location-talk button')
    const label = bar.querySelector('.workspace-pathway-switch .toolbar-btn-content > span')
    const presentMenu = bar.querySelector('.toolbar-split > button:last-child')
    return {
      talkTitleWidth: box(title).width,
      presentFits: box(presentMenu).right <= box(bar).right,
      titleClearsPathway: box(title).right <= box(label.closest('button')).left
    }
  })
  assert.ok(titleGeometry.talkTitleWidth >= 95 && titleGeometry.presentFits && titleGeometry.titleClearsPathway,
    'the long pathway still leaves room for the talk title and Present menu at 1000 px: ' + JSON.stringify(titleGeometry))

  if (look) {
    for (const [width, height] of [[1000, 631], [1440, 900]]) {
      await page.setViewportSize({ width, height })
      for (const theme of ['light', 'dark']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
        await selectPath('Short version')
        const capture = async suffix => console.log('PATHWAYS_LOOK ' + theme + '-' + width + 'x' + height + '-' + suffix + ' ' +
          (await page.screenshot({ type: 'jpeg', quality: 86, animations: 'disabled' })).toString('base64'))
        const boxes = await page.evaluate(() => {
          const box = el => { const rect = el.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } }
          const bar = document.querySelector('.workspace-view-titlebar')
          const tools = document.querySelector('.workspace-centre .tw-action-bar')
          const title = bar.querySelector('.editor-location-talk .toolbar-btn-content > span')
          const pathway = bar.querySelector('.workspace-pathway-switch .toolbar-btn-content > span')
          return {
            bar: box(bar), tools: box(tools), children: [...bar.children].map(box),
            titleTruncates: title.scrollWidth > title.clientWidth,
            pathwayFits: pathway.clientWidth > 0 && pathway.scrollWidth <= pathway.clientWidth,
            dock: box(document.querySelector('[data-pathway-dock]')),
            status: box(document.querySelector('[data-status-notice-slot]').parentElement)
          }
        })
        assert.ok(boxes.titleTruncates)
        assert.ok(boxes.pathwayFits, 'the ordinary pathway name fits next to a long title')
        assert.ok(boxes.children.every(item => item.left >= macWindowChromeFallback.inline),
          'title-bar controls start after the shared Mac window-control inset')
        assert.ok(boxes.children.every((item, i) => item.top >= boxes.bar.top && item.bottom <= boxes.bar.bottom &&
          item.right <= boxes.bar.right && (!i || item.left >= boxes.children[i - 1].right)), JSON.stringify(boxes))
        assert.equal(boxes.tools.top, boxes.bar.bottom)
        assert.equal(boxes.dock.left, 0)
        assert.equal(boxes.status.bottom, height, 'the workspace fills the available height')
        console.log('PASS geometry', width, height, theme, 'bars', boxes.tools.bottom - boxes.bar.top, 'px')
        await capture('dock')
        await switcher.click()
        await page.getByRole('menuitem', { name: 'Manage pathways…', exact: true }).waitFor()
        await capture('menu')
        await page.keyboard.press('Escape')
      }
    }
  }

  await page.evaluate(() => window.openEmptyTalk())
  await titleMenu.getByText('Seed catalogue', { exact: true }).waitFor()
  const add = dock.getByRole('button', { name: 'New', exact: true })
  await add.waitFor()
  await switcher.waitFor({ state: 'detached' })
  await add.click()
  await page.getByRole('dialog', { name: 'New pathway', exact: true }).waitFor()
  assert.deepEqual(errors, [])
  console.log('PASS a talk without pathways has the direct creation control and inherits no selection')
}

async function checkEntrySlide(page) {
  const slide = page.locator('[data-view="slide"]')
  const crumb = slide.locator('.workspace-slide-crumb strong')
  const opening = page.getByRole('group', { name: 'View', exact: true })
  await page.locator('[data-view="grid"]').waitFor()
  await opening.getByRole('button', { name: 'Slide', exact: true }).click()
  await crumb.waitFor()
  assert.equal(await crumb.textContent(), 'Slide 1 of 5', 'a talk with a generated title followed by a section opens on slide 1')
  const title = slide.getByTitle('Slide preview', { exact: true })
  await title.waitFor()
  await slide.locator('iframe[title="Slide preview"][src="about:blank#deck-title"]').waitFor()
  console.log('PASS opening a talk shows the generated title at index zero')

  const vault = page.getByRole('navigation', { name: 'Talk location' }).getByRole('button', { name: 'Vault', exact: true })
  const toolbar = page.getByRole('group', { name: 'View', exact: true })
  const grid = page.locator('[data-view="grid"]')
  await vault.click()
  const row = page.locator('.tl-tree [data-talk-slug="garden-0"]')
  await grid.locator('[data-slide-index="0"][data-active="true"]').waitFor()
  await row.click()
  await crumb.filter({ hasText: 'Slide 1 of 5' }).waitFor()
  await toolbar.getByRole('button', { name: 'Grid', exact: true }).click()
  const section = grid.locator('.grid-cell[data-slide-index="1"]')
  await section.click()
  await grid.press('Enter')
  await crumb.filter({ hasText: 'Slide 2 of 5' }).waitFor()
  await page.locator('[data-sidebar][data-slides-mode="previews"]').waitFor()
  await vault.click()
  assert.equal(await vault.getAttribute('aria-expanded'), 'true')

  await toolbar.getByRole('button', { name: 'Grid', exact: true }).click()
  await page.getByRole('button', { name: 'Hide sidebar', exact: true }).click()
  await toolbar.getByRole('button', { name: 'Slide', exact: true }).click()
  await crumb.filter({ hasText: 'Slide 2 of 5' }).waitFor()
  const showSidebar = page.getByRole('button', { name: 'Show sidebar', exact: true })
  await showSidebar.waitFor()
  await showSidebar.click()
  await page.getByRole('complementary', { name: 'Vault browser' }).waitFor()
  await page.getByRole('button', { name: 'Slides', exact: true }).click()
  await page.locator('[data-sidebar][data-slides-mode="previews"]').waitFor()
  console.log('PASS browsing temporarily shows Grid, Enter opens the selected slide with previews, and a collapsed sidebar stays collapsed')
}

async function checkSidebarSearch(page) {
  await page.locator('.workspace-pathway-switch').getByText('Full talk').waitFor()
  const expand = page.getByRole('button', { name: 'Show sidebar', exact: true })
  if (await expand.isVisible()) await expand.click()
  const sidebar = page.locator('[data-sidebar]')
  const search = sidebar.getByRole('searchbox', { name: 'Search the slide outline' })
  const previewButton = sidebar.getByRole('button', { name: 'Show slides as previews' })
  assert.equal(await previewButton.getAttribute('aria-pressed'), 'true')
  await search.waitFor({ timeout: 5000 })
  await page.getByRole('navigation', { name: 'Talk location' }).getByRole('button', { name: 'Vault', exact: true }).click()
  await page.keyboard.press('ControlOrMeta+Shift+O')
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search the slide outline')
  for (const [query, expected] of [
    ['t: seedlings', 'Planting the seedlings'],
    ['compacted soil', 'Preparing the beds'],
    ['harvest-photo.png', 'Counting the harvest']
  ]) {
    await search.fill(query)
    await sidebar.locator('[data-so-hitcount]').getByText('1 of 1').waitFor()
    const matches = sidebar.locator('.so-slide .so-slide-title')
    await matches.getByText(expected, { exact: false }).waitFor()
    assert.deepEqual(await matches.allTextContents(), [expected])
  }
  await sidebar.getByRole('button', { name: 'Show slides as an outline' }).click()
  assert.equal(await search.inputValue(), 'harvest-photo.png', 'Outline reads the Previews query')
  await previewButton.click()
  assert.equal(await search.inputValue(), 'harvest-photo.png', 'Previews reads the Outline query')
  await search.fill('')
  await sidebar.locator('.tw-slide-card').first().waitFor()
  await page.setViewportSize({ width: 1440, height: 900 })
  await sidebar.evaluate(el => { el.style.width = '252px' })
  assert.equal(await previewButton.innerText(), 'Previews')
  assert.equal(await sidebar.getByRole('button', { name: 'Show slides as an outline' }).innerText(), 'Outline')
  if (searchShot) await sidebar.screenshot({ path: searchShot, animations: 'disabled' })
  const inspector = page.locator('[data-rc-tab="inspector"] [aria-selected="true"]')
  await inspector.waitFor()
  const scratchpad = page.locator('[data-rc-tab="scratchpad"] [role="tab"]')
  await scratchpad.click()
  assert.equal(await scratchpad.getAttribute('aria-selected'), 'true')
  await page.evaluate(() => window.openEmptyTalk())
  await page.getByRole('navigation', { name: 'Talk location' }).getByText('Seed catalogue').waitFor()
  await inspector.waitFor()
  console.log('PASS Inspector opens even with Scratchpad docked, and opening another talk selects it again.')
  console.log('PASS Slides Previews search focuses with the shortcut and filters by title, body and picture filename')
}


async function checkEditorNavigation(page, label) {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const start = page.getByRole('region', { name: 'Vault Explorer', exact: true })
  const recent = start.getByRole('group', { name: 'Recent talks', exact: true })
  const titlebar = page.locator('.workspace-view-titlebar')
  const location = titlebar.getByRole('navigation', { name: 'Talk location' })
  const views = page.getByRole('group', { name: 'View', exact: true })
  const browser = page.getByRole('complementary', { name: 'Vault browser' })
  const previews = page.locator('[data-sidebar][data-slides-mode="previews"]')
  const inspectorToggle = titlebar.getByTestId('sidebar-toggle')
  const inspector = page.locator('[data-right-column]')
  const vaultButton = location.getByRole('button', { name: 'Vault', exact: true })
  const openTalkFolder = () => page.viewportSize().width > 1100
    ? location.getByRole('button', { name: 'Field notes', exact: true }).click()
    : vaultButton.click()
  const activeSlide = () => page.locator('.workspace-slide-crumb strong')
  const measureBars = details => {
    const bars = [...document.querySelectorAll('.workspace-view-titlebar, .workspace-centre > .tw-action-bar')]
    const geometry = bars.map(bar => {
      const box = bar.getBoundingClientRect()
      const toolbarGroups = '.tw-action-bar-fit, .tw-action-bar-end, .workspace-view-controls, .workspace-view-switch'
      const flatten = child => child.matches(toolbarGroups) ? [...child.children].flatMap(flatten) : [child]
      const children = [...bar.children].flatMap(flatten)
        .filter(child => child.getClientRects().length && !child.matches('.tw-action-bar-measure-clip, [role=tooltip], [role=menu]'))
      let previousRight = box.left
      const outside = children.flatMap(child => {
        const bounds = child.getBoundingClientRect()
        const fits = bounds.left >= previousRight - 1 && bounds.right <= box.right + 1 &&
          bounds.top >= box.top && bounds.bottom <= box.bottom
        previousRight = bounds.right
        const clipped = [...child.querySelectorAll('.pane-btn-label')].some(label =>
          label.getClientRects().length && label.scrollWidth > label.clientWidth + 1)
        return fits && !clipped ? [] : [{ control: child.className, bounds: bounds.toJSON() }]
      })
      return { top: box.top, bottom: box.bottom, width: box.width, outside,
        ...(details ? { controls: children.map(child => [child.className, child.getBoundingClientRect().toJSON()]) } : {}) }
    })
    return details ? geometry : geometry.length === 2 &&
      geometry[0].bottom === geometry[1].top && geometry.every(bar => bar.outside.length === 0)
  }
  const snapshot = async name => {
    // Sidebars resize the toolbar, whose overflow is recalculated by a ResizeObserver.
    try {
      await page.waitForFunction(measureBars, false)
    } catch (error) {
      const geometry = await page.evaluate(measureBars, true)
      throw new Error(`${label} ${name}: ${JSON.stringify(geometry)}`, { cause: error })
    }
    if (navigationShots) {
      const slideSurface = page.locator('.workspace-slide-view')
      if (await slideSurface.isVisible()) await slideSurface.evaluate(element => { element.scrollTop = 0 })
      await page.screenshot({ path: join(navigationShots, `${label}-${name}.png`), animations: 'disabled' })
    }
  }

  await recent.locator('button.vx-talk-open').filter({ hasText: 'Field notes from the garden' }).click()
  await start.waitFor({ state: 'hidden' })
  const grid = page.locator('[data-view="grid"]')
  await grid.locator('.grid-cell[data-slide-index="0"][data-active="true"]').waitFor()
  await previews.waitFor()
  await grid.locator('.grid-cell[data-slide-index="0"]').dblclick()
  await activeSlide().filter({ hasText: 'Slide 1 of 5' }).waitFor()

  await location.getByRole('button', { name: 'Vault', exact: true }).click()
  const folder = browser.locator('[data-folder-path="Projects/Field notes"]')
  await folder.waitFor()
  assert.equal(await folder.getAttribute('aria-expanded'), 'true')
  assert.equal(await folder.getAttribute('aria-current'), 'location')
  await browser.locator('[data-talk-slug="garden-0"]').getByText('Open', { exact: true }).waitFor()
  await grid.locator('.grid-cell[data-slide-index="0"][data-active="true"]').waitFor()
  assert.equal(await previews.count(), 0)
  await snapshot('vault-before-pick')
  await grid.locator('.grid-cell[data-slide-index="1"]').click()
  await grid.locator('.grid-cell[data-slide-index="1"][data-active="true"]').waitFor()
  await page.getByRole('button', { name: 'Slides', exact: true }).click()
  await previews.waitFor()
  await activeSlide().filter({ hasText: 'Slide 1 of 5' }).waitFor()

  await openTalkFolder()
  await browser.locator('[data-talk-slug="garden-1"]').click()
  await location.getByTitle('Talk menu').getByText('Seed catalogue').waitFor()
  await browser.waitFor({ state: 'hidden' })
  await grid.locator('.grid-cell[data-slide-index="0"][data-active="true"]').waitFor()
  await grid.locator('.grid-cell[data-slide-index="2"]').dblclick()
  await activeSlide().filter({ hasText: 'Slide 3 of 5' }).waitFor()
  await previews.waitFor()
  if (page.viewportSize().width < 1200) {
    await previews.locator('.tw-slide-card[data-slide-index="2"]').waitFor()
  }
  await vaultButton.click()
  await grid.locator('.grid-cell[data-slide-index="2"][data-active="true"]').waitFor()
  await browser.locator('[data-talk-slug="garden-1"]').click()
  await activeSlide().filter({ hasText: 'Slide 3 of 5' }).waitFor()
  await previews.waitFor()

  if (await inspectorToggle.getAttribute('aria-pressed') === 'true') await inspectorToggle.click()
  await inspector.waitFor({ state: 'hidden' })
  for (const view of ['Slide', 'Grid', 'Outline', 'Markdown']) {
    const button = views.getByRole('button', { name: view, exact: true })
    await button.click()
    await page.locator(`[data-view="${view.toLowerCase()}"]`).waitFor()
    assert.equal(await button.getAttribute('aria-pressed'), 'true')
    assert.match(await button.getAttribute('title'), new RegExp(view + ' view'))
    assert.equal(await button.locator('.pane-btn-label').isVisible(), page.viewportSize().width >= 1250)
    await previews.waitFor()
    await snapshot(view.toLowerCase())
    await location.getByRole('button', { name: 'Vault', exact: true }).click()
    await browser.waitFor()
    await snapshot('vault-' + view.toLowerCase())
    await page.getByRole('button', { name: 'Slides', exact: true }).click()
  }

  await inspectorToggle.click()
  await inspector.waitFor()
  await snapshot('with-inspector')
  if (page.viewportSize().width === 1000) {
    await page.setViewportSize({ width: 800, height: 600 })
    await inspector.waitFor({ state: 'hidden' })
    await location.getByTitle('Talk menu').getByText('Seed catalogue').waitFor()
    await snapshot('minimum-window')
    await page.setViewportSize({ width: 1000, height: 631 })
    await inspector.waitFor()
  }
  await page.keyboard.press('ControlOrMeta+Alt+KeyG')
  const find = page.locator('[data-right-column] [data-rc-tab="find"]')
  await find.waitFor()
  assert.equal(await page.locator('[data-right-column] [data-rc-tab]').last().getAttribute('data-rc-tab'), 'find')
  await find.getByRole('button', { name: 'Close Find', exact: true }).click()
  await find.waitFor({ state: 'detached' })
  await inspectorToggle.click()
  const pathways = titlebar.getByRole('button', { name: 'Pathways', exact: true })
  await pathways.click()
  const dock = page.locator('[data-pathway-dock]')
  await dock.waitFor()
  assert.equal(await pathways.getAttribute('aria-pressed'), 'true')
  await pathways.click()
  await dock.waitFor({ state: 'hidden' })
  assert.equal(await pathways.getAttribute('aria-pressed'), 'false')
  await pathways.click()
  await dock.waitFor()
  await snapshot('pathways')
  await titlebar.getByRole('button', { name: 'Present', exact: true }).click()
  await page.waitForFunction(() => window.presented?.[2] === 'presenter')
  await page.keyboard.press('ControlOrMeta+Shift+T')
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Filter talks')
  await dock.waitFor({ state: 'hidden' })
  await openTalkFolder()
  await browser.getByRole('button', { name: 'Open the full Vault Explorer' }).click()
  const explorer = page.getByRole('dialog', { name: 'Vault Explorer', exact: true })
  await explorer.getByRole('heading', { name: /Talks in Field notes/ }).waitFor()
  await explorer.locator('.vx-talk-open').filter({ hasText: 'Field notes from the garden' }).click()
  await grid.locator('.grid-cell').first().waitFor()
  assert.equal(await views.getByRole('button', { name: 'Grid', exact: true }).getAttribute('aria-pressed'), 'true')
  assert.deepEqual(errors, [])
  console.log('PASS editor navigation journey', label, 'including Recent, four views, Pathways, Present and return to Explorer')
}


async function checkVaultGridCommands(page) {
  const recent = page.getByRole('group', { name: 'Recent talks', exact: true })
  const location = page.getByRole('navigation', { name: 'Talk location' })
  const vault = location.getByRole('button', { name: 'Vault', exact: true })
  const browser = page.getByRole('complementary', { name: 'Vault browser' })
  const views = page.getByRole('group', { name: 'View', exact: true })
  const grid = page.locator('[data-view="grid"]')
  const card = number => grid.locator(`.grid-cell[data-slide-index="${number - 1}"]`)
  const current = number => page.locator('.workspace-slide-crumb strong').filter({ hasText: `Slide ${number} of` })
  const pickSeven = async () => {
    await vault.click()
    await card(7).click()
    await card(7).and(page.locator('[data-active="true"]')).waitFor()
  }

  await recent.locator('button.vx-talk-open').filter({ hasText: 'Field notes from the garden' }).click()
  await card(3).dblclick()
  await current(3).waitFor()

  await vault.click()
  await browser.getByRole('button', { name: 'Open the full Vault Explorer' }).click()
  const explorer = page.getByRole('dialog', { name: 'Vault Explorer', exact: true })
  await explorer.waitFor()
  await page.evaluate(() => window.openSlideInCurrentWindow(1))
  await explorer.waitFor({ state: 'hidden' })
  await browser.waitFor({ state: 'hidden', timeout: 3000 })
  await page.locator('[data-view="slide"]').getByText(/^Slide 2 of /).waitFor()
  console.log('PASS opening a slide hit in the current talk returns from the Vault browser to the matching slide')
  await views.getByRole('button', { name: 'Grid', exact: true }).click()
  await card(3).dblclick()
  await current(3).waitFor()

  await pickSeven()
  await page.keyboard.press('ControlOrMeta+KeyK')
  const actions = page.getByRole('dialog', { name: 'Actions here' })
  await actions.getByRole('textbox', { name: 'Filter actions' }).fill('Copy slide')
  await actions.locator('[data-actions-here-row="slide-copy"]').click()
  await page.waitForFunction(() => window.copiedSlide?.includes('### Labelling the seed boxes'))
  assert.doesNotMatch(await page.evaluate(() => window.copiedSlide), /Preparing the beds/)
  await views.getByRole('button', { name: 'Slide', exact: true }).click()
  await browser.waitFor({ state: 'hidden' })
  await current(3).waitFor()

  await pickSeven()
  await views.getByRole('button', { name: 'Grid', exact: true }).click()
  await browser.getByRole('button', { name: 'Open the full Vault Explorer' }).waitFor()
  await browser.locator('[data-talk-slug="garden-0"]').click()
  await card(7).and(page.locator('[data-active="true"]')).waitFor()
  await card(3).dblclick()

  await current(3).waitFor()
  await pickSeven()
  await grid.press('Enter')
  await browser.waitFor({ state: 'hidden' })
  await current(7).waitFor()
  await page.locator('[data-view="slide"] .cm-content').press('Escape')
  await current(7).waitFor()
  await views.getByRole('button', { name: 'Grid', exact: true }).click()
  await card(3).dblclick()

  await current(3).waitFor()
  await pickSeven()
  await page.evaluate(() => window.runMenuCommand('set-aside-slides'))
  await page.waitForFunction(() => window.setAsideSlides?.[0]?.slideId === 'boxes' &&
    window.savedOutline && !window.savedOutline.includes('{id=boxes}'))
  const effect = await page.evaluate(() => ({ copies: window.setAsideSlides, outline: window.savedOutline }))
  assert.deepEqual(effect.copies.map(row => row.title), ['Labelling the seed boxes'])
  assert.match(effect.outline, /### Preparing the beds/)
  console.log('PASS temporary Grid targets card 7 from Actions here and the native Set aside command while Slide was on 3')

  await page.getByRole('button', { name: 'Slides', exact: true }).click()
  await page.evaluate(() => window.runMenuCommand('deck-design'))
  const talkTab = page.locator('[data-talk-tab]')
  await talkTab.locator('#deck-defaults').fill('\n  image: left')
  await talkTab.locator('[data-talk-draft-bar]').waitFor()
  await page.clock.install()
  await vault.click()
  await browser.locator('[data-talk-slug="garden-1"]').click()
  const draft = page.getByRole('dialog', { name: 'You have unsaved changes to Frame defaults.' })
  await draft.waitFor()
  await page.clock.fastForward(61_000)
  assert.equal(await draft.isVisible(), true)
  assert.equal(await page.getByText('Couldn’t open that talk. Try again from Vault.', { exact: true }).count(), 0)
  await draft.getByRole('button', { name: 'Discard', exact: true }).click()
  await location.getByTitle('Talk menu').getByText('Seed catalogue').waitFor()
  await card(1).and(page.locator('[data-active="true"]')).waitFor()
  console.log('PASS the Vault switch waits for the draft decision after the non-interactive timeout window')

  await page.evaluate(() => window.runMenuCommand('metadata'))
  const title = talkTab.getByRole('textbox', { name: 'Title', exact: true })
  const saveChanges = talkTab.getByRole('button', { name: 'Save changes', exact: true })
  const breadcrumb = location.getByTitle('Talk menu')
  await title.fill('Garden catalogue: revised notes')
  await saveChanges.waitFor()
  assert.equal(await breadcrumb.getAttribute('aria-label'), 'Seed catalogue')
  await saveChanges.click()
  await breadcrumb.getByText('Garden catalogue: revised notes', { exact: true }).waitFor()
  await talkTab.getByRole('button', { name: 'Split into title and subtitle', exact: true }).click()
  await breadcrumb.getByText('Garden catalogue', { exact: true }).waitFor()
  await page.waitForFunction(() => window.savedOutline?.includes('subtitle: revised notes'))
  console.log('PASS the breadcrumb follows the saved title after editing it and splitting the subtitle')
}
