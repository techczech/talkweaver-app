// Hidden Electron exercise of the paired TalkWeaver presenter and Audience windows.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron } from 'playwright'
import sharp from 'sharp'
import { ensureFreshBuild } from './lib/ensure-fresh-build.mjs'
import { evaluateMain, runInMain } from './lib/main-process-evaluate.mjs'
import { testProfileEnv } from './lib/test-profile.mjs'
import { openTalkByTitle } from './lib/talklist.mjs'
import { deckSession, waitForDeckWindow } from './lib/deck-windows.mjs'
import { writeCaptureInWorkingFolder } from '../src/main/live-page-capture-core.ts'

const repo = resolve('.')
await ensureFreshBuild(repo)
const root = mkdtempSync(join(tmpdir(), 'tw-page-follow-'))
const vault = join(root, 'vault')
const userData = join(root, 'userData')
const talk = join(vault, 'scroll-test')
const assets = join(talk, 'assets', 'live-page-captures')
const outline = join(talk, 'scroll-test-outline.md')
const remoteOrigin = 'http://tw-scroll-fixture.test'
const remote = remoteOrigin + '/fixture'
const remoteNext = remoteOrigin + '/next?step=2#detail'
const remoteRewrite = remoteOrigin + '/rewrite'
const remoteRedirect = remoteOrigin + '/redirect'
const remoteLanded = remoteOrigin + '/landed'
const page = `<!doctype html><title>Scroll fixture</title><style>
body { margin: 0; }
section { height: 125px; }
@media (min-width: 640px) { section { height: 165px; } }
@media (min-height: 500px) { section { height: 210px; } }
#inner { position: fixed; top: 20px; right: 30px; width: 120px; height: 80px; overflow: auto; }
#click-target { position: fixed; left: 270px; top: 110px; width: 120px; height: 44px; }
</style>
<button id="click-target" onclick="this.dataset.clicked = String(event.isTrusted)">Click target</button>
<button id="widget-route" onclick="location.hash = 'detail'">Widget detail</button>
<a id="remote-route" href="${remoteNext}">Next page</a>
<div id="inner"><div style="height:1100px"></div></div>
${Array.from({ length: 70 }, (_, i) => `<section>Band ${i}</section>`).join('')}`
const routeRequests = new Map()
const fixture = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  if (url.origin === 'http://127.0.0.1' && url.pathname === '/live') {
    res.writeHead(200, { 'Content-Type': 'text/html', 'X-Frame-Options': 'DENY' })
    res.end(page)
    return
  }
  if (url.origin !== remoteOrigin) { res.writeHead(404).end(); return }
  routeRequests.set(url.href, (routeRequests.get(url.href) ?? 0) + 1)
  if (url.href === remoteRedirect) { res.writeHead(302, { Location: remoteLanded }).end(); return }
  const rewrite = url.pathname === '/rewrite' ? `<script>
    const here = new URL(location.href);
    here.searchParams.set('copy', String(Math.random()));
    history.replaceState(null, '', here);
  </script>` : ''
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
  res.end(page.replace('</title>', '</title>' + rewrite))
})
let app
try {
  await new Promise((ready, reject) => fixture.listen(0, '127.0.0.1', ready).once('error', reject))
  const live = `http://127.0.0.1:${fixture.address().port}/live`
  const sourceTemplate = `---
title: Scroll fixture
outline_version: 2
auto_title_slide: false
auto_thanks_slide: false
---

### Start {id=start}

- Presenting test

### Live page {layout=media id=live}

[Embed: ${live}]
<!-- saved views {capture} -->
![Entire page, 27 Oct 2026 11:05](CAPTURE_IMAGE){capture}

### Framed page {layout=copy-visual id=framed}

- This text stays on the slide beside the page.

[Embed: ${remote}]

### Local HTML widget {layout=media id=widget}

[Embed: widget.html]

### Captured page on a composed slide {layout=copy-visual id=captured}

- A full-page capture beside slide text.

[Embed: ${remote}]
<!-- saved views {capture} -->
![Entire page, 27 Oct 2026 11:05](CAPTURE_IMAGE){capture}
`
  mkdirSync(userData, { recursive: true })
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(userData, 'config.json'), JSON.stringify({ vaultRoot: vault }))
  writeFileSync(outline, sourceTemplate)
  writeFileSync(join(talk, 'widget.html'), page)
  const jpeg = await sharp({ create: { width: 640, height: 2600, channels: 3, background: '#4d7872' } }).jpeg().toBuffer()
  const { dev, ino } = statSync(outline)
  let captureResult
  process.chdir(talk)
  try {
    captureResult = writeCaptureInWorkingFolder({
      realRoot: realpathSync(vault), realTalkPath: realpathSync(talk), outlineName: 'scroll-test-outline.md',
      outline: { dev, ino }, pageUrl: remote, jpeg,
      capture: { id: 'cap-123456789abc', capturedAt: '2026-10-27T11:05:00.000Z', slideId: 'captured',
        width: 640, height: 2600, source: 'audience', viewport: { w: 640, h: 500, zoom: 1 },
        scroll: { fx: 0, fy: 0 }, mode: 'page', slideMarkup: true }
    })
  } finally { process.chdir(repo) }
  assert.equal(captureResult.ok, true, JSON.stringify(captureResult))
  const source = sourceTemplate.replaceAll('CAPTURE_IMAGE', captureResult.image)
  writeFileSync(outline, source)
  const env = { ...process.env, TW_E2E: '1', ...testProfileEnv(userData), TW_E2E_LIVE_PAGE_ALLOW: `127.0.0.1:${fixture.address().port}` }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ cwd: repo, args: ['.', `--user-data-dir=${userData}`], env })
  const main = await app.firstWindow()
  await openTalkByTitle(main, 'Scroll fixture', { timeout: 45_000 })
  // Serve both hops of the 302 from a reserved fixture hostname with the app's request guards installed.
  await runInMain(app, ({ session }, port) =>
    session.defaultSession.setProxy({ mode: 'fixed_servers', proxyRules: `http=127.0.0.1:${port}` }),
  fixture.address().port)

  const reply = await main.evaluate(({ outline, source }) => window.tw.talk.present(outline, source, 'presenter'), { outline, source })
  assert.equal(reply.success, true, JSON.stringify(reply))
  const presenter = await waitForDeckWindow(app, 'presenter')
  presenter.setDefaultTimeout(15_000)
  await presenter.locator('#presenterAudienceApp').evaluate(button => button.click())
  let audience = await waitForDeckWindow(app, 'audience', { session: deckSession(presenter) })
  audience.setDefaultTimeout(15_000)

  const hiddenBounds = await runInMain(app, ({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows()
    const presenter = windows.find(w => /[?&]presenter=1/.test(w.webContents.getURL()))
    const audience = windows.find(w => /[?&]audience=1/.test(w.webContents.getURL()))
    presenter.setContentSize(1220, 750)
    audience.setContentSize(1024, 840)
    return { hidden: windows.every(w => !w.isVisible()), presenter: presenter.getContentSize(), audience: audience.getContentSize() }
  })
  assert.equal(hiddenBounds.hidden, true)
  assert.notDeepEqual(hiddenBounds.presenter, hiddenBounds.audience)
  console.log('Hidden deck sizes', hiddenBounds)

  const select = async id => {
    await presenter.evaluate(id => { location.hash = id }, id)
    await audience.locator(`.slide.active[data-id="${id}"]`).waitFor()
  }
  const probe = `(() => {
    const sections = Array.from(document.querySelectorAll('section')).filter(el => {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < innerHeight;
    }).map(el => el.textContent);
    return { width: innerWidth, height: innerHeight, x: scrollX, y: scrollY,
      nested: document.getElementById('inner')?.scrollTop, sections };
  })()`
  const waitFor = async (label, read, accepts) => {
    let value
    const deadline = Date.now() + 12_000
    while (Date.now() < deadline) {
      value = await read()
      if (accepts(value)) return value
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    assert.fail(`${label}: ${JSON.stringify(value)}`)
  }
  const equalViewport = ([p, a]) => p?.sections?.length && a?.sections?.length && p.width === a.width && p.height === a.height
  const check = async (label, presenter, audience) => {
    const read = () => Promise.all([presenter(probe), audience(probe)])
    await waitFor(`${label} viewport`, read, equalViewport)
    await presenter("window.scrollTo({ top: 1240, behavior: 'instant' })")
    await waitFor(`${label} document`, read, ([p, a]) => equalViewport([p, a]) && p.y === 1240 && a.y === 1240)
    await presenter("document.getElementById('inner').scrollTop = 187")
    const [p, a] = await waitFor(`${label} nested container`, read, ([p, a]) => a?.nested === 187 && p?.nested === 187)
    assert.deepEqual(a, p, label)
    console.log(`PASS ${label}`, JSON.stringify(p))
  }

  const confirmDormant = async () => {
    await select('start')
    await presenter.waitForFunction(() => document.documentElement.dataset.twPageActivity === 'plain' &&
      document.documentElement.dataset.twPageActivityBridge === '1')
    await presenter.evaluate(() => {
      if (typeof window.__twTestActivityPolls === 'number') return
      window.__twTestActivityPolls = 0
      for (const name of ['__twPageFollowSlot', '__twLivePageSlot']) {
        const read = window[name]
        window[name] = (...args) => { window.__twTestActivityPolls++; return read(...args) }
      }
    })
    const read = () => presenter.evaluate(() => window.__twTestActivityPolls)
    // Observe a window longer than either interval after their pending idle probes settle.
    await waitFor('plain slide suspends both presenter slot polls', async () => {
      const before = await read()
      await new Promise(resolve => setTimeout(resolve, 650))
      return (await read()) - before
    }, calls => calls === 0)
  }

  const inFrame = (presenting, page, selector) => async code => {
    const index = await page.locator(selector).evaluate(frame => Array.prototype.indexOf.call(window.frames, frame.contentWindow))
    return evaluateMain(app, ({ BrowserWindow }, { presenting, index, code }) => {
      const role = presenting ? /[?&]presenter=1/ : /[?&]audience=1/
      const win = BrowserWindow.getAllWindows().find(w => role.test(w.webContents.getURL()))
      const frame = win?.webContents.mainFrame.frames[index]
      if (!frame || frame.detached) return undefined
      return frame.executeJavaScript(code, false).catch(() => undefined)
    }, { presenting, index, code })
  }
  const checkFrame = async (id, label) => {
    await select(id)
    await presenter.locator('#currentPreview iframe[data-follow-key]').waitFor({ state: 'attached' })
    const presenterFrame = inFrame(true, presenter, '#currentPreview iframe[data-follow-key]')
    const audienceFrame = inFrame(false, audience, '.slide.active figure.slide-embed > iframe')
    await check(label, presenterFrame, audienceFrame)
    const route = id === 'framed' ? remoteNext : 'about:srcdoc#detail'
    const action = id === 'framed' ? 'remote-route' : 'widget-route'
    await presenterFrame(`document.getElementById('${action}').click()`).catch(() => undefined)
    await waitFor(`${label} navigation`, () => Promise.all([presenterFrame('location.href'), audienceFrame('location.href')]),
      ([p, a]) => p === route && a === route)
    await presenterFrame("window.scrollTo({ top: 560, behavior: 'instant' })")
    await waitFor(`${label} follows after navigation`, () => audienceFrame('scrollY'), value => value === 560)
    console.log(`PASS ${label} follows navigation and subsequent scrolling`)
    return { presenterFrame, audienceFrame }
  }

  await confirmDormant()
  await checkFrame('widget', 'sandboxed embed wakes from a plain slide')
  await confirmDormant()
  await select('live')
  const view = (isPresenter, code) => evaluateMain(app, async ({ BrowserWindow }, { isPresenter, code, live }) => {
    const role = isPresenter ? /[?&]presenter=1/ : /[?&]audience=1/
    const win = BrowserWindow.getAllWindows().find(w => role.test(w.webContents.getURL()))
    const view = win?.contentView.children.find(v => v.webContents?.getURL().split('#')[0] === live && v.getVisible())
    return view?.webContents.executeJavaScript(code)
  }, { isPresenter, code, live })
  await check('top-level live page', code => view(true, code), code => view(false, code))
  const checkLiveNavigation = async (label, hash) => {
    await view(true, `location.hash = ${JSON.stringify(hash)}`)
    await waitFor(`${label} in-page route`, () => Promise.all([view(true, 'location.hash'), view(false, 'location.hash')]),
      values => values.every(value => value === '#' + hash))
    await view(true, "window.scrollTo({ top: 650, behavior: 'instant' })")
    await waitFor(`${label} scroll after navigation`, () => view(false, 'scrollY'), value => value === 650)
    console.log(`PASS ${label} in-page navigation and scroll`)
  }
  await checkLiveNavigation('native page wakes from a plain slide', 'native-wake')

  const pressDeckKey = (keyCode, modifiers = []) => runInMain(app, ({ BrowserWindow }, { url, keyCode, modifiers }) => {
    const contents = BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === url)?.webContents
    if (!contents) throw new Error('The fixture presenter is missing')
    contents.focus()
    contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
    contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
  }, { url: presenter.url(), keyCode, modifiers })

  // F5 opens the existing session's audience when it is already paired. Observe
  // the real command's button action, then verify that the pair still follows.
  await confirmDormant()
  await presenter.locator('#presenterAudienceApp').evaluate(button => {
    button.addEventListener('click', () => { window.__twTestF5OpenedAudience = true }, { once: true })
  })
  await pressDeckKey('F5')
  await presenter.waitForFunction(() => window.__twTestF5OpenedAudience === true)
  audience = await waitForDeckWindow(app, 'audience', { session: deckSession(presenter) })
  await audience.locator('.slide.active[data-id="start"]').waitFor()
  await confirmDormant()
  await select('live')
  await check('native page after F5', code => view(true, code), code => view(false, code))
  await checkLiveNavigation('after F5', 'f5-wake')
  await confirmDormant()
  const preRefreshAudience = audience
  const preRefreshSession = deckSession(presenter)
  await pressDeckKey('R', [process.platform === 'darwin' ? 'meta' : 'control'])
  await presenter.waitForURL(url => url.searchParams.has('session') &&
    url.searchParams.get('session') !== preRefreshSession, { timeout: 45_000 })
  audience = await waitForDeckWindow(app, 'audience', { session: deckSession(presenter) })
  await audience.locator('.slide.active[data-id="start"]').waitFor()
  await waitFor('refresh replaces the old audience', () => preRefreshAudience.isClosed(), Boolean)
  assert.notEqual(deckSession(presenter), preRefreshSession)
  assert.equal(deckSession(audience), deckSession(presenter))
  await confirmDormant()
  await select('live')
  await check('native page after Refresh', code => view(true, code), code => view(false, code))
  await checkLiveNavigation('after Refresh', 'refresh-wake')
  await confirmDormant()
  await checkFrame('widget', 'sandboxed embed wakes after F5 and Refresh')
  await select('live')
  await check('native page before Interact', code => view(true, code), code => view(false, code))

  await presenter.locator('#currentPreview .live-page-interact').click()
  await presenter.waitForFunction(() => window.__twLivePageSlot()?.interact === true)
  const click = await runInMain(app, async ({ BrowserWindow }, live) => {
    const presenter = BrowserWindow.getAllWindows().find(w => /[?&]presenter=1/.test(w.webContents.getURL()))
    const view = presenter.contentView.children.find(v => v.webContents?.getURL() === live && v.getVisible())
    const { width, height } = view.getBounds()
    const hit = await view.webContents.executeJavaScript(`(() => {
      const rect = document.getElementById('click-target').getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, width: innerWidth, height: innerHeight }
    })()`)
    const scale = Math.min(width / hit.width, height / hit.height)
    const x = Math.round(hit.x * scale)
    const y = Math.round(hit.y * scale)
    view.webContents.sendInputEvent({ type: 'mouseMove', x, y })
    view.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
    view.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    return { scale, x, y }
  }, live)
  assert.ok(click.scale > 0 && click.scale < 1, JSON.stringify(click))
  await waitFor('Interact on the scaled view hits the intended button',
    () => view(true, "document.getElementById('click-target').dataset.clicked"), value => value === 'true')
  console.log('PASS trusted click in scaled native Interact mode', click)

  await presenter.locator('#currentPreview .live-page-gallery').click()
  const saved = [presenter.locator('#currentPreview .live-page-saved.is-page'), audience.locator('.slide.active .live-page-saved.is-page')]
  const savedState = box => box.evaluate(el => ({ width: el.clientWidth, height: el.clientHeight, y: el.scrollTop, picture: el.querySelector('img').naturalHeight }))
  const readSaved = () => Promise.all(saved.map(savedState))
  const sameSaved = ([p, a]) => p.width === a.width && p.height === a.height && p.picture === 2600 && a.picture === 2600
  await waitFor('saved view viewport', readSaved, sameSaved)
  await saved[0].evaluate(el => { el.scrollTop = 570 })
  const [p, a] = await waitFor('saved view scroll', readSaved, values => sameSaved(values) && values[1].y === 570)
  assert.deepEqual(p, a)
  console.log('PASS entire-page saved view', p)

  for (const [id, label] of [['framed', 'remote iframe in a composed slide'], ['widget', 'sandboxed local HTML widget']]) {
    console.log(`Checking ${label}`)
    const { presenterFrame, audienceFrame } = await checkFrame(id, label)
    if (id === 'framed') {
      const rewritten = remoteRewrite + '?copy=presenter'
      for (const [description, requested, hasLanded] of [
        ['per-copy URL rewrite', rewritten, url => url?.startsWith(remoteRewrite + '?copy=') && url !== rewritten],
        ['HTTP redirect', remoteRedirect, url => url === remoteLanded]
      ]) {
        // Change the presenter's route in place so only the audience makes a network request.
        await presenterFrame(`history.replaceState(null, '', ${JSON.stringify(requested)})`)
        const landed = await waitFor(`${description} landing`, () => audienceFrame('location.href'), hasLanded)
        for (const y of [810, 1020]) {
          await presenterFrame(`window.scrollTo({ top: ${y}, behavior: 'instant' })`)
          await waitFor(`${description} scroll to ${y}`, () => audienceFrame('scrollY'), value => value === y)
        }
        assert.equal(await audienceFrame('location.href'), landed)
        assert.equal(routeRequests.get(requested), 1, `${description} makes one audience request`)
        console.log(`PASS ${description} makes one audience request and scrolling continues`)
      }
    }
  }
  await select('captured')
  const capture = [
    presenter.locator('#currentPreview > .embed-saved-views'),
    audience.locator('.slide.active .embed-saved-views'),
  ]
  const captureState = box => box.evaluate(el => {
    const scroll = el.querySelector('.embed-saved-view-scroll')
    return { width: el.clientWidth, height: el.clientHeight, viewport: scroll?.clientHeight, y: scroll?.scrollTop }
  })
  const readCapture = () => Promise.all(capture.map(captureState))
  await waitFor('captured page viewport', readCapture, ([p, a]) => p.viewport > 0 && p.width === a.width && p.height === a.height && p.viewport === a.viewport)
  await capture[0].locator('.embed-saved-view-scroll').evaluate(el => { el.scrollTop = 410 })
  const [ps, as] = await waitFor('captured page scroll', readCapture, ([, a]) => a.y === 410)
  assert.deepEqual(ps, as)
  console.log('PASS entire-page capture on a composed slide', ps)

  const sandboxedReply = await main.evaluate(({ outline, source }) => window.tw.talk.present(outline, source, 'window'), { outline, source })
  assert.equal(sandboxedReply.success, true, JSON.stringify(sandboxedReply))
  const sandboxedPresentation = await waitForDeckWindow(app, 'standalone')
  await sandboxedPresentation.waitForFunction(() => document.documentElement.dataset.twPageActivityBridge === '1')
  const prefs = await evaluateMain(app, ({ BrowserWindow }, url) =>
    BrowserWindow.getAllWindows().find(w => w.webContents.getURL() === url)?.webContents.getLastWebPreferences()?.sandbox,
  sandboxedPresentation.url())
  assert.equal(prefs, true, 'the presentEdit preload ran in a sandboxed renderer')
  assert.ok(await evaluateMain(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().every(w => !w.isVisible())))
  console.log('PASS the sandboxed presentation preload mounts the top-frame activity signal')
} catch (error) {
  console.error('Paired page scroll failed:', error)
  process.exitCode = 1
} finally {
  fixture.close()
  fixture.closeAllConnections()
  if (app) {
    const child = app.process()
    const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : once(child, 'exit')
    // This exercise owns a disposable app and profile. The regular quit flow is tested separately.
    const terminate = setTimeout(() => child.kill('SIGKILL'), 5000)
    try {
      void app.evaluate(({ app }) => { setImmediate(() => app.exit(0)) }).catch(() => {})
      await exited
    } finally { clearTimeout(terminate) }
  }
  rmSync(root, { recursive: true, force: true })
}
