import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { createScratchpadStore } from '../src/main/scratchpad-store.ts'
import { listResearch, researchUsagePathResolver } from '../src/main/research-reader.ts'
import { prepareSource } from '../compiler/scripts/lib/08-source-adapters.mjs'
import { extractSlides } from '../compiler/scripts/lib/04-html-extraction.mjs'
import { captureEntryName, encodeCaptureEntry } from '../compiler/scripts/lib/live-page-captures.mjs'

const title = 'Watering trials in the garden'
const sourceUrl = 'https://example.test/garden/trial-notes'
const firstViewUrl = 'https://example.test/garden/first-view'
const firstViewImage = 'assets/live-page-captures/abcdef1234567890.jpg'
const quote = 'The shaded beds held water through the dry weeks.'
const paragraph = 'Three volunteers recorded soil moisture before the morning watering round.'
const mainFile = 'watering.md'
const quoteFile = 'quotation.md'
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 210"><rect width="420" height="210" fill="#d4e9f3"/><circle cx="343" cy="47" r="24" fill="#fce8a0"/><path d="M0 125Q88 82 192 118T420 117V210H0Z" fill="#73a453"/><rect x="40" y="146" width="340" height="44" rx="8" fill="#72472d"/><path d="M58 164H360" stroke="#9dc66f" stroke-width="12" stroke-linecap="round" stroke-dasharray="10 31"/></svg>'
const capture = {
  id: 'cap-1234567890ab', image: 'assets/live-page-captures/1234567890abcdef.jpg',
  capturedAt: '2026-11-20T09:30:00.000Z', slideId: 'p2', width: 420, height: 210, source: 'window',
  viewport: { w: 420, h: 210, zoom: 1 }, scroll: { fx: 0, fy: 0 }
}

export async function writeResearchReaderFixture(folder, newPageUrl) {
  const research = join(folder, 'research'), assets = join(folder, 'assets')
  mkdirSync(research, { recursive: true })
  mkdirSync(join(assets, 'live-page-captures'), { recursive: true })
  writeFileSync(join(research, 'beds.svg'), svg)
  writeFileSync(join(research, 'watering.html'), '<title>Watering planner</title><h1>Watering planner</h1><p>Water the shaded beds first.</p><script>parent.researchWidgetRan=true</script>')
  const file = (name, heading, body) => writeFileSync(join(research, name), [
    '---', 'title: ' + heading, 'kind: evidence', 'created: 2026-11-20', 'by: fixture',
    'sources:', '  - url: ' + sourceUrl, '---', body, ''
  ].join('\n'))
  file(mainFile, title, [
    paragraph, '', '> ' + quote, '> — Morgan Hill', '',
    '[Trial notes](https://example.test/garden/trial-notes)', '',
    '![Beds at the start of the trial](beds.svg "Beds at dawn")', '',
    '[Embed: watering.html]', '',
    ...(newPageUrl ? [`[A new garden page](${newPageUrl})`, ''] : []),
    '| Bed | Moisture |', '| --- | --- |', '| A | 28% |', '| B | 34% |', '',
    '- Check the sheltered beds', '- Measure after sunrise', '- Record the readings'
  ].join('\n'))
  file(quoteFile, 'Shaded beds quotation', '> ' + quote + '\n> — Morgan Hill')
  file('other.md', 'Equipment checklist', 'Check the rain gauge before each visit.')
  const original = readFileSync(join(research, mainFile))
  const cover = await sharp(Buffer.from(svg)).jpeg().toBuffer()
  writeFileSync(join(folder, capture.image), cover)
  writeFileSync(join(assets, 'live-page-captures', captureEntryName(capture)), encodeCaptureEntry(sourceUrl, { ...capture, bytes: cover.length }))
  return { original, research }
}

export async function researchReaderFixture(page, folder, vaultRoot) {
  const fixture = await writeResearchReaderFixture(folder, firstViewUrl)
  const { research } = fixture
  const assets = join(folder, 'assets')
  const store = createScratchpadStore(folder)
  await page.exposeFunction('listResearchFixture', input => listResearch(input, { vaultRoot }))
  await page.exposeFunction('researchUsageFixture', (outline, paths) => {
    const resolve = researchUsagePathResolver(outline, [vaultRoot])
    return paths.flatMap(path => {
      const file = resolve(path)
      return file ? [[path, file]] : []
    })
  })
  await page.exposeFunction('putResearchScratchpadFixture', async inputs => ({ ok: true, ...await store.addSlides(inputs) }))
  await page.exposeFunction('copyResearchPictureFixture', bytes => {
    writeFileSync(join(assets, 'reader-beds.svg'), Buffer.from(bytes))
    return ['assets/reader-beds.svg']
  })
  const firstView = { image: firstViewImage, capturedAt: capture.capturedAt }
  const firstCapture = Promise.withResolvers()
  let cachedView
  let captureCount = 0
  await page.exposeFunction('researchFirstViewFixture', async ({ outlinePath, slideId, pageUrl }) => {
    assert.equal(join(folder, 'garden-outline.md'), outlinePath)
    assert.match(slideId, /^[\da-f-]{36}$/)
    assert.equal(pageUrl, firstViewUrl)
    assert.doesNotMatch(readFileSync(outlinePath, 'utf8'), new RegExp(slideId))
    if (!cachedView) {
      captureCount++
      copyFileSync(join(folder, capture.image), join(folder, firstViewImage))
      cachedView = firstView
      await firstCapture.promise
    }
    return cachedView
  })
  await page.exposeFunction('copyResearchPageFixture', () => {
    copyFileSync(join(research, 'watering.html'), join(assets, 'reader-watering.html'))
    return { ok: true, embedPath: 'assets/reader-watering.html' }
  })
  return { ...fixture, store, finishFirstCapture: firstCapture.resolve, captureCount: () => captureCount }
}

export const researchReaderIpc = `
Object.assign(window.tw.research, {
  list: input => window.listResearchFixture(input),
  usagePaths: (outline, paths) => window.researchUsageFixture(outline, paths),
  search: async input => input.scope === 'everything'
    ? { ok: true, skipped: 0, limited: false, items: [{
      archive: true, file: '/outside-fixture-vault/archived-entry.md', project: '', projectTitle: 'Fixture archive',
      title: 'Archive passage', kind: 'evidence', created: '', by: '', prompt: '', sources: [], artefacts: [],
      body: 'A synthetic archive passage is available to read.', preview: 'A synthetic archive passage.'
    }] } : window.listResearchFixture(input),
  firstPageView: input => window.researchFirstViewFixture(input),
  copyPage: () => window.copyResearchPageFixture(),
  whereUsed: () => { throw new Error('Used in must never call Scout or the usage IPC') }
})
window.tw.objects = { ...window.tw.objects, earlierViews: async (_outline, url) => ({ ok: true, views: url === ${JSON.stringify(sourceUrl)} ? ${JSON.stringify([capture])} : [] }) }
window.tw.asset.pasteTalkPictures = (_outline, pictures) => window.copyResearchPictureFixture(Array.from(new Uint8Array(pictures[0])))
let scratchObserver
Object.assign(window.tw.scratchpad, {
  onChanged: callback => { scratchObserver = callback; return () => {} },
  addSlides: async (slides, outline) => {
    if (outline !== window.researchFixtureOutline) throw new Error('Wrong Scratchpad destination')
    const reply = await window.putResearchScratchpadFixture(slides)
    scratchObserver?.(reply.snapshot)
    return reply
  }
})
let outlineRequest
window.tw.outline = { ...window.tw.outline, onEditorDocumentRequest: handler => { outlineRequest = handler; return () => {} } }
window.tw.research.insert = (file, slide) => outlineRequest({ kind: 'research-insert', outlinePath: window.researchFixtureOutline, file, slide })
`

export async function checkResearchReader(page, outline, fixture, screenshotDirectory) {
  const sidebar = page.locator('.sidebar-wrap')
  const panel = page.getByRole('complementary', { name: 'Research', exact: true })
  const reader = page.getByRole('region', { name: 'Research reader' })
  const part = name => reader.getByRole('region', { name, exact: true })
  const markdown = () => readFileSync(outline, 'utf8')
  const compile = async () => prepareSource(outline, markdown(), 'Garden meeting', statSync(outline))
  const inserted = (deck, index = 3) => deck.slides[index]
  const rendered = (deck, id) => extractSlides(deck.fullHtml).find(slide => slide.id === id)
  const select = text => page.evaluate(text => {
    const walker = document.createTreeWalker(document.querySelector('.research-reader'), NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const at = node.textContent.indexOf(text)
      if (at < 0) continue
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + text.length)
      window.getSelection().removeAllRanges()
      window.getSelection().addRange(range)
      return true
    }
    return false
  }, text)
  await page.waitForFunction(() => window.compiledRows?.some(row => row.slide_id === 'p2'))
  await sidebar.getByText('Volunteer shifts', { exact: true }).first().click()
  await page.getByRole('tablist', { name: 'Sidebar' }).getByRole('button', { name: 'Research', exact: true }).click()
  await panel.getByRole('option', { name: new RegExp(title) }).click()
  await reader.getByRole('heading', { name: title, exact: true }).waitFor()
  assert.equal(await reader.locator('[data-mode-back]').innerText(), 'Back to slide 3')
  assert.ok(await sidebar.isVisible() && await panel.getByRole('listbox').isVisible())
  assert.equal(await page.locator('.workspace-slide-input').isVisible(), false)
  await part('picture').getByRole('img').evaluate(img => img.decode())
  assert.match(await part('picture').innerText(), /Beds at dawn/)
  await reader.frameLocator('iframe').getByRole('heading', { name: 'Watering planner' }).waitFor()
  assert.equal(await page.evaluate(() => window.researchWidgetRan), undefined)
  const larger = reader.getByRole('button', { name: 'Larger text' })
  const prose = part('text').first().locator('p')
  const font = () => prose.evaluate(el => parseFloat(getComputedStyle(el).fontSize))
  const originalFont = await font()
  await larger.click()
  assert.ok(await font() > originalFont)
  const largerFont = await font()
  const make = (kind) => part(kind).getByRole('button', { name: `Make ${kind} slide`, exact: true })
  const usedButton = () => reader.getByRole('button', { name: 'Slide 4 in this talk · Show', exact: true }).last()
  const undo = page.locator('[data-status-notice-slot]').getByRole('button', { name: 'Undo', exact: true })
  await make('quote').click()
  await usedButton().waitFor()
  await undo.waitFor()
  await panel.getByRole('button', { name: `Slide 4 “${title}”`, exact: true }).waitFor()
  let deck = await compile(), slide = inserted(deck)
  assert.equal(deck.slides[2].title, 'Volunteer shifts')
  assert.equal(deck.slides[4].title, 'Garden photographs')
  assert.equal(slide.layout, 'quote')
  assert.equal(slide.blocks[0].text, quote)
  assert.equal(slide.blocks[0].cite, `[Morgan Hill](${sourceUrl})`)
  assert.match(rendered(deck, slide.id).html, /href="https:\/\/example\.test\/garden\/trial-notes"/)
  assert.doesNotMatch(rendered(deck, slide.id).html, /research\/watering\.md|Source:/)
  assert.match(markdown(), /:::notes[\s\S]+research\/watering\.md/)
  await undo.click()
  await make('quote').waitFor()
  await reader.getByText('Not used in this talk yet').waitFor()
  await page.waitForFunction(() => !window.savedFixture.includes('research/watering.md'))
  await part('table').getByRole('button', { name: 'Put in Scratchpad', exact: true }).click()
  await part('table').getByRole('button', { name: 'In Scratchpad', exact: true }).waitFor()
  const scratch = (await fixture.store.load()).items[0]
  assert.equal(scratch.batch.source, 'research')
  assert.match(scratch.slide.markdown, /\| A \| 28% \|/)
  await page.getByRole('button', { name: /Slide Scratchpad.*Expand/ }).click()
  await page.getByText('From research', { exact: true }).waitFor()
  await page.getByRole('button', { name: /^Collapse(?: slide scratchpad)?$/i }).click()
  await prose.scrollIntoViewIfNeeded()
  assert.equal(await select('recorded soil moisture'), true)
  await reader.getByRole('button', { name: 'Make text slide from selection', exact: true }).click()
  await usedButton().waitFor()
  deck = await compile(); slide = inserted(deck)
  assert.equal(slide.layout, 'statement')
  assert.equal(slide.blocks[0].text, 'recorded soil moisture')
  await usedButton().click()
  await reader.waitFor({ state: 'detached' })
  await page.locator('.workspace-slide-input').waitFor()
  await page.waitForFunction(() => document.querySelector('.workspace-slide-input')?.textContent?.includes('recorded soil moisture'))
  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForFunction(() => !window.savedFixture.includes('research/watering.md'))
  await sidebar.getByText('Volunteer shifts', { exact: true }).first().click()
  await panel.getByRole('option', { name: new RegExp(title) }).click()
  assert.equal(await font(), largerFont, 'text size survives returning to the slide')
  await reader.getByRole('button', { name: 'Smaller text' }).click()
  await reader.getByRole('button', { name: 'Back to slide 3' }).click()
  await reader.waitFor({ state: 'detached' })
  await panel.getByRole('option', { name: new RegExp(title) }).click()
  for (const [button, region, assertSlide] of [
    ['Make web page slide', 'web page', (slide, html) => {
      assert.equal(slide.layout, 'media')
      assert.equal(slide.blocks[0].resourceUrl, sourceUrl)
      assert.match(html, /embed-saved-views/)
    }],
    ['Make picture slide', 'picture', (slide, html) => {
      assert.equal(slide.layout, 'media')
      assert.equal(slide.blocks[0].caption, 'Beds at dawn')
      assert.match(html, /<img[^>]+alt="Beds at the start of the trial"/)
    }],
    ['Make web page slide', 'embedded page', (slide, html) => {
      assert.equal(slide.blocks[0].type, 'embed')
      assert.match(html, /data-embed-doc/)
    }],
    ['Make table slide', 'table', (slide, html) => {
      assert.equal(slide.layout, 'table')
      assert.deepEqual(slide.blocks[0].rows, [['A', '28%'], ['B', '34%']])
      assert.match(html, /<table\b/)
    }],
    ['Make points slide', 'points', (slide, html) => {
      assert.equal(slide.layout, 'list')
      assert.deepEqual(slide.blocks[0].items, ['Check the sheltered beds', 'Measure after sunrise', 'Record the readings'])
      assert.match(html, /Measure after sunrise/)
    }],
    ['Make text slide', 'text', (slide, html) => {
      assert.equal(slide.layout, 'statement')
      assert.equal(slide.blocks[0].text, paragraph)
      assert.match(html, /Three volunteers recorded soil moisture/)
    }]
  ]) {
    const section = region === 'embedded page' ? part('web page').filter({ hasText: 'watering.html' }) : part(region).first()
    await section.getByRole('button', { name: button, exact: true }).click()
    await usedButton().waitFor({ timeout: 7000 }).catch(async error => {
      const notice = await page.locator('[data-status-notice-slot]').innerText()
      const labels = await reader.getByRole('button').allTextContents()
      throw new Error(`${button} (${region}) — ${notice} — ${labels.join(', ')}`, { cause: error })
    })
    deck = await compile(); slide = inserted(deck)
    assertSlide(slide, rendered(deck, slide.id).html)
    await undo.click()
    await section.getByRole('button', { name: button, exact: true }).waitFor()
  }
  const newPage = part('web page').filter({ hasText: firstViewUrl })
  const makeNewPage = newPage.getByRole('button', { name: 'Make web page slide', exact: true })
  await makeNewPage.click()
  const capturing = newPage.getByRole('button', { name: 'Capturing…', exact: true })
  try {
    await capturing.waitFor()
    assert.equal(await capturing.isDisabled(), true)
  } finally { fixture.finishFirstCapture() }
  await usedButton().waitFor()
  assert.ok(markdown().includes(`[Embed: ${firstViewUrl}]
<!-- saved views {capture} -->
`))
  assert.ok(markdown().includes(`(${firstViewImage}){capture}`))
  deck = await compile(); slide = inserted(deck)
  assert.equal(slide.blocks[0].resourceUrl, firstViewUrl)
  assert.match(rendered(deck, slide.id).html, /embed-saved-views/)
  await undo.click()
  await makeNewPage.waitFor()
  await page.waitForFunction(image => !window.savedFixture.includes(image), firstViewImage)
  assert.ok(!markdown().includes(firstViewImage), 'one Undo removes the slide and its view reference')
  await makeNewPage.click()
  await usedButton().waitFor()
  assert.ok(markdown().includes(`(${firstViewImage}){capture}`))
  assert.equal(fixture.captureCount(), 1)
  await undo.click()
  await page.waitForFunction(image => !window.savedFixture.includes(image), firstViewImage)
  const list = part('points')
  await list.scrollIntoViewIfNeeded()
  assert.equal(await select('Measure after sunrise'), true)
  await reader.getByRole('button', { name: 'Make points slide from selection', exact: true }).click()
  await usedButton().waitFor()
  assert.deepEqual(inserted(await compile()).blocks[0].items, ['Measure after sunrise'])
  await undo.click()
  await reader.getByText('Not used in this talk yet').waitFor()
  // Whole-item Make slide goes through the same editor request the desktop main process uses.
  await reader.getByRole('button', { name: 'Back to slide 3' }).click()
  await panel.getByRole('option', { name: /Shaded beds quotation/ }).click()
  await panel.getByRole('button', { name: 'Make slide', exact: true }).click()
  await page.waitForFunction(() => window.savedFixture.includes('research/quotation.md'))
  deck = await compile(); slide = deck.slides.find(slide => slide.title === 'Shaded beds quotation')
  assert.equal(slide.layout, 'quote')
  assert.deepEqual(slide.blocks.map(block => block.type), ['quote'])
  assert.equal(slide.blocks[0].cite, `[Morgan Hill](${sourceUrl})`)
  assert.doesNotMatch(rendered(deck, slide.id).html, /research\/quotation\.md|Source:/)
  await page.keyboard.press('ControlOrMeta+z')
  await page.waitForFunction(() => !window.savedFixture.includes('research/quotation.md'))
  await panel.getByRole('option', { name: new RegExp(title) }).click()
  assert.deepEqual(readFileSync(join(fixture.research, mainFile)), fixture.original)
  if (screenshotDirectory) {
    mkdirSync(screenshotDirectory, { recursive: true })
    for (const [width, height] of [[1440, 900], [1000, 631]]) {
      await page.setViewportSize({ width, height })
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme })
        await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme)
        await reader.locator('.research-reader-scroll').evaluate(el => { el.scrollTop = 0 })
        const screenshot = join(screenshotDirectory, `${width}x${height}-${theme}.png`)
        await page.screenshot({ path: screenshot, animations: 'disabled', scale: 'css' })
        console.log(`Screenshot ${screenshot}`)
      }
    }
  }
  const beforeArchive = markdown()
  await panel.getByRole('button', { name: 'Everything', exact: true }).click()
  await panel.getByRole('option', { name: /Archive passage/ }).click()
  await reader.getByText('From your archive — read only', { exact: true }).waitFor()
  assert.doesNotMatch(await reader.innerText(), /Invalid Date/)
  assert.equal(await reader.getByRole('button', { name: /Make .* slide|Put in Scratchpad/ }).count(), 0)
  assert.equal(await panel.getByRole('button', { name: /Make slide|Insert here/ }).count(), 0)
  assert.equal(await select('synthetic archive passage'), true)
  assert.equal(await reader.getByRole('group', { name: 'Selected text actions' }).count(), 0)
  assert.equal(markdown(), beforeArchive)
  assert.equal((await fixture.store.load()).items.length, 1, 'reading an archive passage does not write a Scratchpad card')
  console.log('Research reader: real workspace, slide placement, history, Scratchpad, selection, both sidebars, and renders for all six parts pass.')
}
