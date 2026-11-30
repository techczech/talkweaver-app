import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { markSlidePreviewHtml } from '../src/shared/slide-preview.ts'

const editor = 'https://editor-fixture.test'
const preview = 'https://preview-fixture.test'
const pane = '<!doctype html><div id="root"></div><script src="/fixture.js"></script>'
const rawDeck = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<main id="stage">
<section class="slide" data-id="deck-title">Cover</section>
<section class="slide" data-id="about">First slide</section>
<section class="slide" data-id="next">Next slide</section>
<section class="slide" data-id="deck-thanks">Closing</section>
</main>
<script>
function selectSlide() {
  for (const slide of document.querySelectorAll('.slide')) {
    slide.classList.toggle('active', slide.dataset.id === (location.hash.slice(1) || 'about'));
  }
}
selectSlide();
window.addEventListener('hashchange', selectSlide);
</script></body></html>`
const deck = markSlidePreviewHtml(rawDeck, { localPages: true })

const bundle = await build({
  stdin: { loader: 'tsx', resolveDir: fileURLToPath(new URL('../', import.meta.url)), contents: `
    import { createRoot } from 'react-dom/client'
    import { flushSync } from 'react-dom'
    import FixedDeckPreview from './src/renderer/src/components/FixedDeckPreview.tsx'
    const root = createRoot(document.getElementById('root'))
    window.showPreview = src => flushSync(() =>
      root.render(<FixedDeckPreview keepFrame prioritisePreview title="Inspector live preview" src={src} />))
  ` },
  bundle: true, jsx: 'automatic', write: false
})

const browser = await chromium.launch({ headless: true })
try {
  const scratch = await mkdtemp(join(tmpdir(), 'tw-preview-navigation-'))
  try {
    await Promise.all([
      writeFile(join(scratch, 'editor.html'), pane.replace('/fixture.js', './fixture.js')),
      writeFile(join(scratch, 'fixture.js'), bundle.outputFiles[0].text),
      writeFile(join(scratch, 'deck.html'), rawDeck)
    ])
    const local = await browser.newPage()
    try {
      await local.goto(pathToFileURL(join(scratch, 'editor.html')).href)
      const url = pathToFileURL(join(scratch, 'deck.html')).href
      const iframe = local.locator('iframe[title="Inspector live preview"]')
      const stage = iframe.contentFrame()
      await local.evaluate(() => {
        document.addEventListener('load', event => {
          if (event.target instanceof HTMLIFrameElement) event.target.dataset.fixtureLoaded = 'true'
        }, true)
      })
      await local.evaluate(url => window.showPreview(url), url + '#about')
      await stage.locator('.slide.active[data-id="about"]').waitFor()
      await iframe.and(local.locator('[data-fixture-loaded]')).waitFor()
      await stage.locator('body').evaluate(node => { node.dataset.fixtureDocument = 'original' })
      for (const id of ['deck-title', 'deck-thanks']) {
        await local.evaluate(url => window.showPreview(url), url + '#' + id)
        assert.equal(await iframe.getAttribute('src'), url + '#' + id, 'loaded local decks accept fragment changes')
        await stage.locator(`.slide.active[data-id="${id}"]`).waitFor()
        assert.equal(await stage.locator('body').getAttribute('data-fixture-document'), 'original',
          'the generated slide uses the existing document')
      }
    } finally {
      await local.close()
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
  console.log('PASS a loaded local deck switches to its generated cover and closing slides')

  const page = await browser.newPage()
  await page.route(editor + '/**', route => route.request().url().endsWith('/fixture.js')
    ? route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
    : route.fulfill({ contentType: 'text/html', body: pane }))
  const attempts = new Map()
  const failures = []
  let releaseBody
  const bodyReady = new Promise(resolve => { releaseBody = resolve })
  await page.route(preview + '/**', async route => {
    const path = new URL(route.request().url()).pathname
    const attempt = (attempts.get(path) ?? 0) + 1
    attempts.set(path, attempt)
    if (path === '/late-fragment') await bodyReady
    else if (attempt === 1 || (path === '/manual-retry' && attempt === 2)) return route.abort('aborted')
    return route.fulfill({ contentType: 'text/html', body: deck })
  })
  page.on('requestfailed', request => {
    if (request.url().startsWith(preview)) failures.push(request.failure()?.errorText)
  })
  await page.goto(editor)
  const show = src => page.evaluate(url => window.showPreview(url), src)
  const iframe = page.locator('iframe[title="Inspector live preview"]')
  const stage = page.frameLocator('iframe[title="Inspector live preview"]')

  const first = preview + '/late-fragment'
  const requested = page.waitForRequest(request => request.url() === first)
  await show(first)
  await requested
  await show(first + '#next')
  try {
    assert.equal(await iframe.getAttribute('src'), first, 'projection must not replace a provisional navigation')
  } finally {
    releaseBody()
  }
  await stage.locator('.slide.active[data-id="next"]').waitFor()
  assert.equal(await iframe.getAttribute('src'), first + '#next')
  assert.equal(attempts.get('/late-fragment'), 1, 'the late fragment lands without another document request')

  await show(undefined)
  await show(preview + '/once-aborted#about')
  await stage.locator('.slide.active[data-id="about"]').waitFor({ timeout: 10_000 })
  assert.deepEqual(failures, ['net::ERR_ABORTED'], 'the first browser navigation was actually aborted')
  assert.equal(attempts.get('/once-aborted'), 2, 'the same preview document is retried once')
  await show(preview + '/once-aborted#next')
  await stage.locator('.slide.active[data-id="next"]').waitFor()
  assert.equal(attempts.get('/once-aborted'), 2, 'clean navigation keeps the recovered document')

  await show(undefined)
  await show(preview + '/manual-retry#about')
  await page.getByRole('status').getByText('This slide couldn’t be previewed.').waitFor({ timeout: 15_000 })
  assert.equal(attempts.get('/manual-retry'), 2, 'a second abort exhausts the retry')
  assert.equal(await page.locator('.tw-fixed-deck-preview__canvas').getAttribute('aria-hidden'), 'true',
    'the failure state hides the preview canvas')
  await page.getByRole('button', { name: 'Try again', exact: true }).click({ timeout: 1500 })
  await stage.locator('.slide.active[data-id="about"]').waitFor()
  assert.equal(attempts.get('/manual-retry'), 3, 'Try again makes a fresh document request')
  await page.getByText('This slide couldn’t be previewed.', { exact: true }).waitFor({ state: 'detached' })
  console.log('PASS provisional fragments wait for commit, an abort retries once, and Try again starts a fresh load')
} finally {
  await browser.close()
}
