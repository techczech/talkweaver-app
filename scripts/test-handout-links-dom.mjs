import assert from 'node:assert/strict'
import { mkdtemp, mkdir, stat, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const root = resolve(import.meta.dirname, '..')
const directory = await mkdtemp(join(tmpdir(), 'tw-handout-links-dom-'))
const shots = process.env.SHOTS ? resolve(process.env.SHOTS) : null
const baseline = process.env.TW_LINKS_BASELINE ? resolve(process.env.TW_LINKS_BASELINE) : null
const publicUrl = 'https://handouts.fyi/workshop/'
const linkUrl = 'https://resources.example.org/workshop/?week=1'
const quoteAddress = 'https://resources.example.org/workshops/advanced-outline-editing/participant-materials/session-notes'
const listAddress = 'https://resources.example.org/workshops/advanced-outline-editing/participant-materials/handout_(practice)'
const md = [
  '---', 'title: Workshop links', 'auto_title_slide: false', 'auto_thanks_slide: false', '---',
  '', '### Where to find the workshop materials {id=links}', '',
  'Open the workshop at ' + publicUrl, '', '[QR: ' + publicUrl + ']', '',
  '[Download the workshop materials](' + linkUrl + ')', '',
  '### Quoted link {id=quoted-link}', '{quote form=plain}', '',
  `> The tutor said "Read ${quoteAddress}" before we meet.`, '',
  '### Listed link {id=listed-link}', '{list}', '',
  `- Read (${listAddress}).`, '',
].join('\n')
const path = join(directory, 'workshop-outline.md')
await writeFile(path, md)
const style = { width: 1350, height: 860 }
let browser

async function compile(checkout, prefix) {
  const load = name => import(pathToFileURL(join(checkout, 'compiler/scripts/lib', name)).href)
  const [{ prepareSource }, { extractSlides, extractStyles }, { buildShareHtml }, { makeQrSvg }] = await Promise.all([
    load('08-source-adapters.mjs'), load('04-html-extraction.mjs'), load('09-output-builders.mjs'), load('01-cli-utils.mjs'),
  ])
  const model = await prepareSource(path, md, null, await stat(path))
  const options = { title: 'Workshop links', slug: 'workshop', includeNotes: false, license: null,
    slides: extractSlides(model.fullHtml), styles: extractStyles(model.fullHtml) }
  const home = { url: publicUrl, slidesHref: `${prefix}-slides.html`, qr: makeQrSvg(publicUrl) }
  const output = {
    deck: model.fullHtml,
    slides: buildShareHtml(options),
    handout: buildShareHtml({ ...options, home }),
    live: buildShareHtml({ ...options, home, workerBaseUrl: 'https://live.example.test' }),
  }
  for (const [name, html] of Object.entries(output)) await writeFile(join(directory, `${prefix}-${name}.html`), html)
  return name => pathToFileURL(join(directory, `${prefix}-${name}.html`)).href
}

async function verifyNewTab(page, selector, href) {
  const before = page.url()
  const slideId = await page.locator('.slide.active').getAttribute('data-id')
  const popupPromise = page.waitForEvent('popup')
  await page.locator(selector).click()
  const popup = await popupPromise
  await popup.waitForURL(href)
  assert.equal(await popup.evaluate(() => window.opener), null)
  assert.equal(page.url(), before, 'the original slide stays open')
  assert.equal(await page.locator('.slide.active').getAttribute('data-id'), slideId)
  await popup.close()
}

try {
  const candidates = [['after', await compile(root, 'after')]]
  if (shots && baseline) candidates.unshift(['before', await compile(baseline, 'before')])
  if (shots) await mkdir(shots, { recursive: true })
  browser = await chromium.launch({
    headless: true,
    ...(process.env.TW_HEADLESS_SHELL ? { executablePath: process.env.TW_HEADLESS_SHELL } : {}),
  })
  const context = await browser.newContext({ viewport: style, reducedMotion: 'reduce' })
  await context.route(/^https?:\/\//, route => route.fulfill({ contentType: 'text/html', body: '<p>Local test response</p>' }))
  const page = await context.newPage()
  for (const [prefix, files] of candidates) {
    await page.goto(files('deck') + '#links')
    const active = page.locator('.stage > .slide.active[data-id="links"]')
    await active.waitFor()
    await page.evaluate(() => document.fonts.ready)
    if (shots) await active.screenshot({ path: join(shots, `${prefix}-slide-url-and-qr.png`) })
    await page.goto(files('handout'))
    await page.locator('#hhTitle').waitFor()
    if (shots) await page.screenshot({ path: join(shots, `${prefix}-handout.png`) })
  }

  const [, files] = candidates.at(-1)
  await page.goto(files('slides') + '#links')
  await page.locator('.stage > .slide.active[data-id="links"]').waitFor()
  await verifyNewTab(page, '.slide.active .content-p a[href="' + publicUrl + '"]', publicUrl)
  await verifyNewTab(page, '.slide.active .qr-caption a', publicUrl)
  await verifyNewTab(page, '.slide.active .content-p a[href="' + linkUrl + '"]', linkUrl)

  for (const [id, selector, href, followingText] of [
    ['quoted-link', 'blockquote a', quoteAddress, '" before we meet.'],
    ['listed-link', 'li a', listAddress, ').'],
  ]) {
    await page.goto(files('slides') + '#' + id)
    const anchor = `.slide.active[data-id="${id}"] ${selector}`
    const link = page.locator(anchor)
    assert.equal(await link.getAttribute('href'), href, id)
    assert.equal(await link.evaluate(element => element.nextSibling?.textContent), followingText, id)
    await verifyNewTab(page, anchor, href)
  }

  // Drive the actual public live layout via its client, with no contact to the network or live site.
  await page.addInitScript(() => {
    window.fetch = async url => ({ ok: true, json: async () => String(url).endsWith('/capabilities')
      ? { protocol: 2 } : String(url).endsWith('/status') ? { status: 'open' } : { live: true, sessionId: 'fixture' } })
    window.WebSocket = class {
      static OPEN = 1
      readyState = 1
      constructor() {
        queueMicrotask(() => { this.onopen?.(); this.emit({ type: 'session.hello', protocol: 2 }) })
      }
      send(raw) {
        const message = JSON.parse(raw)
        if (message.type === 'session.sync') queueMicrotask(() => this.emit({
          type: 'session.snapshot', protocol: 2, sessionId: 'fixture', syncId: message.syncId,
          expiresAt: Date.now() + 60000, slideState: { slideId: 'links', reveal: 0, focus: null, revision: 1 }, polls: [], receipts: [],
        }))
      }
      close() { this.readyState = 3 }
      emit(message) { this.onmessage?.({ data: JSON.stringify(message) }) }
    }
  })
  await page.setViewportSize({ width: 430, height: 900 })
  await page.goto(files('live'))
  await page.locator('#handoutHome[data-layout="live"]').waitFor({ timeout: 10000 })
  await verifyNewTab(page, '.slide.active .qr-caption a', publicUrl)
  await verifyNewTab(page, '.slide.active .content-p a[href="' + linkUrl + '"]', linkUrl)
  console.log('PASS real new tabs on the handout and phone live page, with isolated openers and unchanged slides')
} finally {
  await browser?.close()
  await rm(directory, { recursive: true, force: true })
}
