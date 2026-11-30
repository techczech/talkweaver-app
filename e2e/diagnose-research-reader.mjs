// Hidden Electron. The native IPC, writer and asset copies run against a synthetic vault.
import { evaluateMain } from './lib/main-process-evaluate.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import { scratchVault } from './lib/scratch-vault.mjs'
import { ensureFreshBuild } from './lib/ensure-fresh-build.mjs'
import { openTalkByTitle } from './lib/talklist.mjs'
import { testProfileEnv } from './lib/test-profile.mjs'
import { writeResearchReaderFixture } from '../scripts/research-reader-dom-cases.mjs'

using fixture = scratchVault('tw-native-research-reader-')
const root = resolve('.')
const vault = join(fixture.root, 'vault')
const profile = join(fixture.root, 'profile')
const talk = join(vault, 'garden')
const outline = join(talk, 'garden-outline.md')
mkdirSync(talk, { recursive: true })
mkdirSync(profile)
writeFileSync(join(profile, 'config.json'), JSON.stringify({ vaultRoot: vault }))
writeFileSync(outline, [
  '---', 'outline_version: 2', 'title: Garden meeting', 'auto_title_slide: false', 'auto_thanks_slide: false', '---', '',
  '### Volunteer shifts {id=p2}', '', 'Check the shelter before the morning round.', '',
  '### Harvest counts {id=after}', '', 'Leave this slide here.', ''
].join('\n'))
await using web = createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  response.end('<!doctype html><title>A new garden page</title><body style="background:#d4e9f3"><h1>A new garden page</h1></body>')
})
web.listen(0, '127.0.0.1')
await once(web, 'listening')
const address = `127.0.0.1:${web.address().port}`
const firstViewUrl = `http://${address}/garden-first-view`
const research = await writeResearchReaderFixture(talk, firstViewUrl)
const before = new Map(readdirSync(research.research).map(name => [name, readFileSync(join(research.research, name))]))

const env = { TW_E2E: '1', ...testProfileEnv(profile), TW_E2E_LIVE_PAGE_ALLOW: address }
for (const name of ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'SHELL', 'DISPLAY']) {
  if (process.env[name] !== undefined) env[name] = process.env[name]
}
await ensureFreshBuild(root)
const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: root, env })
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  assert.ok(await evaluateMain(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible())))
  await openTalkByTitle(page, 'Garden meeting')
  const panel = page.getByRole('complementary', { name: 'Research', exact: true })
  const reader = page.getByRole('region', { name: 'Research reader' })
  await page.getByRole('tablist', { name: 'Sidebar' }).getByRole('button', { name: 'Research', exact: true }).click()
  await panel.getByRole('option', { name: /Watering trials in the garden/ }).click()
  await reader.frameLocator('iframe').getByRole('heading', { name: 'Watering planner' }).waitFor()
  const source = () => readFileSync(outline, 'utf8')
  await page.exposeFunction('researchOutlineIncludes', text => source().includes(text))
  const make = name => reader.getByRole('button', { name: `Make ${name} slide`, exact: true })
  const show = reader.getByRole('button', { name: 'Slide 2 in this talk · Show', exact: true })
  const undo = page.locator('[data-status-notice-slot]').getByRole('button', { name: 'Undo', exact: true })
  await make('quote').click()
  await show.waitFor()
  assert.match(source(), /Volunteer shifts[\s\S]+\{quote\}[\s\S]+research\/watering\.md[\s\S]+Harvest counts/)
  await undo.click()
  await make('quote').waitFor()
  await make('picture').click()
  await show.waitFor()
  assert.match(source(), /!\[Beds at the start of the trial\]\(assets\/pasted-[\da-f]+\.webp "Beds at dawn"\)/)
  await undo.click()
  await make('picture').waitFor()
  const makePage = part => reader.getByRole('region', { name: 'web page', exact: true }).filter({ hasText: part })
    .getByRole('button', { name: 'Make web page slide', exact: true })
  await makePage('watering.html').click()
  await show.waitFor()
  assert.match(source(), /\[Embed: assets\/watering[^\]]*\.html\]/)
  await undo.click()
  await makePage('watering.html').waitFor()

  await makePage(firstViewUrl).click()
  await show.waitFor()
  const block = source().split(`[Embed: ${firstViewUrl}]`)[1]
  assert.ok(block?.startsWith('\n<!-- saved views {capture} -->\n'))
  const image = /!\[[^\n]+\]\((assets\/live-page-captures\/[a-f0-9]+\.jpg)\)\{capture\}/.exec(block)?.[1]
  assert.ok(image, 'the new slide names the same first view that was saved')
  assert.equal(readFileSync(join(talk, image)).subarray(0, 3).toString('hex'), 'ffd8ff')
  const captureFolder = join(talk, 'assets', 'live-page-captures')
  const records = () => readdirSync(captureFolder).filter(file => file.endsWith('.json'))
    .map(file => JSON.parse(readFileSync(join(captureFolder, file), 'utf8')))
  const newRecords = records().filter(record => record.pageUrl === firstViewUrl)
  assert.equal(newRecords.length, 1)
  assert.equal(newRecords[0].capture.image, image)
  assert.equal(newRecords[0].capture.researchFirstView, true)
  assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible())))
  await undo.click()
  await makePage(firstViewUrl).waitFor()
  await page.waitForFunction(async url => !await window.researchOutlineIncludes(url), firstViewUrl)
  assert.ok(!source().includes(firstViewUrl), 'one Undo removes the web page slide and its saved view reference')
  await makePage(firstViewUrl).click()
  await show.waitFor()
  assert.ok(source().includes(`(${image}){capture}`))
  assert.equal(records().filter(record => record.pageUrl === firstViewUrl).length, 1)
  await undo.click()
  await page.waitForFunction(async url => !await window.researchOutlineIncludes(url), firstViewUrl)
  await reader.getByRole('region', { name: 'table', exact: true }).getByRole('button', { name: 'Put in Scratchpad', exact: true }).click()
  await reader.getByRole('button', { name: 'In Scratchpad', exact: true }).waitFor()
  const scratch = JSON.parse(readFileSync(join(talk, 'scratchpad', 'scratchpad-state.json'), 'utf8'))
  assert.equal(scratch.items[0].batch.source, 'research')
  assert.match(scratch.items[0].slide.markdown, /\| A \| 28% \|/)
  await reader.getByRole('button', { name: 'Back to slide 1', exact: true }).click()
  await reader.waitFor({ state: 'detached' })
  for (const [name, bytes] of before) assert.deepEqual(readFileSync(join(research.research, name)), bytes, name)
  console.log('Native Research reader: slide and Scratchpad writers, Undo, picture and page copies, first saved web page view, unchanged source files.')
} finally { await app.close() }
