/** Hidden real-app regression check. Run with agent-run, against a built checkout and a reference receipt.
 * Use --report-only for release baselines and --repo=PATH for an already built historical revision.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { loadavg } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import sharp from 'sharp'
import { createAppScratch, launchApp } from './lib/launch-app.mjs'
import { evaluateMain } from './lib/main-process-evaluate.mjs'
import { openTalkByTitle } from './lib/talklist.mjs'
import { deckSession, waitForDeckWindow } from './lib/deck-windows.mjs'
import { makeMacProcessSampler, usageBetween } from './lib/mac-process-usage.mjs'

const option = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.split('=').slice(1).join('=')
const historical = option('repo')
const repo = resolve(historical ?? '.')
const output = option('out')
const reportOnly = process.argv.includes('--report-only')
const smoke = process.argv.includes('--smoke')
const idleOnly = process.argv.includes('--idle-only')
assert.ok(!smoke || reportOnly, 'Smoke mode must not be used as a regression check')
assert.ok(!idleOnly || !smoke, 'Use --idle-only or --smoke')
const referencePath = option('against')
assert.ok(reportOnly || referencePath, 'Pass --against=PATH to a full known-good receipt from this Mac, or --report-only')
const reference = reportOnly ? null : JSON.parse(readFileSync(referencePath, 'utf8'))
const idleSeconds = smoke ? 5 : 60
const changes = smoke ? 14 : 100
const throttle = idleOnly ? 1 : 4
const title = 'Synthetic presenting speed'
const slideId = index => 'speed-' + index
function kind(index) {
  if (index > 0 && index % 12 === 0) return index % 24 === 0 ? 'live' : 'embed'
  if (index === 44 || index === 98) return 'video'
  return index % 3 === 1 ? 'image' : 'plain'
}
const page = '<!doctype html><meta charset="utf-8"><title>Synthetic page</title><style>' +
  'body{margin:0}section{padding:20px;min-height:5vh;border-bottom:1px solid #ddd}' +
  '@media(min-width:600px){section{padding:40px}}</style>' +
  Array.from({ length: 90 }, (_, i) => '<section>Fixture band ' + i + '</section>').join('')
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html')
  if (req.url === '/live') res.setHeader('X-Frame-Options', 'DENY')
  res.end(page)
})
const rounded = n => Math.round(n * 10) / 10
const cpuRounded = n => Math.round(n * 100) / 100
const sum = xs => xs.reduce((total, x) => total + x, 0)
function distribution(values) {
  assert.ok(values.every(n => Number.isFinite(n) && n >= 0), 'All measured times must be finite and nonnegative')
  const sorted = values.toSorted((a, b) => a - b)
  const at = p => rounded(sorted[Math.ceil(p * sorted.length) - 1])
  return { n: sorted.length, p50: at(.50), p95: at(.95) }
}

async function writeTalk(outline, origin) {
  const folder = dirname(outline)
  mkdirSync(folder, { recursive: true })
  const pixels = Buffer.alloc(1600 * 900 * 3)
  for (let i = 0; i < pixels.length; i += 3) {
    const x = (i / 3) % 1600, y = Math.floor(i / 4800)
    pixels[i] = (x + y) % 256
    pixels[i + 1] = (3 * x + 5 * y) % 256
    pixels[i + 2] = (x ^ y) % 256
  }
  for (let i = 0; i < 48; i++) {
    await sharp(pixels, { raw: { width: 1600, height: 900, channels: 3 } })
      .modulate({ hue: i * 29 % 360 }).jpeg({ quality: 88 }).toFile(join(folder, 'picture-' + i + '.jpg'))
  }
  copyFileSync(join(import.meta.dirname, 'fixtures/audience-media/clip.webm'), join(folder, 'clip.webm'))
  writeFileSync(join(folder, 'widget.html'), page)
  const slides = Array.from({ length: 136 }, (_, index) => {
    const id = slideId(index)
    const start = '\n### Synthetic slide ' + index
    switch (kind(index)) {
      case 'image': return start + ' {id=' + id + '}\n\n' +
        Array.from({ length: 4 }, (_, i) => '![Fixture picture](picture-' + ((index * 5 + i) % 48) + '.jpg)').join('\n') + '\n'
      case 'live': return start + ' {layout=media id=' + id + '}\n\n[Embed: ' + origin + '/live]\n'
      case 'embed': return start + ' {layout=copy-visual id=' + id + '}\n\n- Fixture page beside text\n\n[Embed: widget.html]\n'
      case 'video': return start + ' {layout=media id=' + id + '}\n\n![Fixture video](clip.webm){controls}\n'
      default: return start + ' {id=' + id + '}\n\n- One fixture point\n- A second fixture point\n- A third fixture point\n' +
        (index % 6 === 2 ? '\n:::notes\nDiscuss the **fixture**. Then ask about [section](#speed-0).\n:::\n' : '')
    }
  })
  const source = '---\noutline_version: 2\ntitle: ' + title +
    '\nauto_title_slide: false\nauto_thanks_slide: false\n---\n' + slides.join('\n')
  writeFileSync(outline, source)
  return source
}

async function measure(app, editor, presenter, audience, fixtureOrigin, sampleProcesses) {
  const targets = Object.fromEntries(await Promise.all(Object.entries({ editor, presenter, audience }).map(async ([role, target]) => {
    const cdp = await app.context().newCDPSession(target)
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle })
    await cdp.send('Performance.enable')
    return [role, cdp]
  })))
  // Native WebContentsView pages are separate targets from their deck windows.
  await evaluateMain(app, ({ app, BrowserWindow, webContents }, { rate, url }) => {
    const throttleViews = async () => {
      const ids = new Set(BrowserWindow.getAllWindows().map(win => win.webContents.id))
      for (const contents of webContents.getAllWebContents()) {
        if (contents.isDestroyed() || ids.has(contents.id) || contents.getURL() !== url || contents.debugger.isAttached()) continue
        try {
          contents.debugger.attach('1.3')
          await contents.debugger.sendCommand('Emulation.setCPUThrottlingRate', { rate })
        } catch { /* a native view can close before its renderer is ready */ }
      }
    }
    app.on('web-contents-created', (_event, contents) => contents.once('dom-ready', () => void throttleViews()))
  }, { rate: throttle, url: fixtureOrigin + '/live' }, { retry: false })
  // Timestamps share the same monotonic clock origin. The second animation callback follows
  // the first paint opportunity for the expected active slide, even with the windows hidden.
  await presenter.evaluate(() => {
    window.addEventListener('keydown', event => {
      if (event.key === 'ArrowRight' && event.isTrusted) window.__speedKey = performance.timeOrigin + performance.now()
    }, { capture: true })
  })
  const decks = { presenter, audience }
  for (const deck of Object.values(decks)) await deck.evaluate(() => {
    const calls = window.__speedCalls = {}
    const queryAll = Element.prototype.querySelectorAll
    calls.slideMaintenanceQueries = 0
    Element.prototype.querySelectorAll = function (selector) {
      if ((selector === 'video' || selector === 'figure.slide-embed' || selector === ':scope > .ct-overlay') &&
          this.classList.contains('slide')) calls.slideMaintenanceQueries++
      return queryAll.call(this, selector)
    }
    const readStorage = Storage.prototype.getItem
    calls.sharedStateReads = 0
    Storage.prototype.getItem = function (key) {
      if (typeof key === 'string' && key.startsWith('html-presentations:') && key.endsWith(':state')) calls.sharedStateReads++
      return readStorage.call(this, key)
    }
    for (const name of ['__twPageFollowSlot', '__twPageFollowSize', '__twLivePageSlot']) {
      const original = window[name]
      if (typeof original !== 'function') continue
      calls[name] = 0
      window[name] = (...args) => { calls[name]++; return original(...args) }
    }
  })
  const deckCalls = async () => Object.fromEntries(await Promise.all(Object.entries(decks).map(async ([role, deck]) =>
    [role, await deck.evaluate(() => window.__speedCalls)])))
  const selection = id => '.slide.active[data-id="' + id + '"]'
  const paintOpportunity = id => audience.evaluate(selector => new Promise((resolve, reject) => {
    const start = performance.now()
    const check = () => {
      if (document.querySelector(selector)) {
        requestAnimationFrame(() => resolve(performance.timeOrigin + performance.now()))
      } else if (performance.now() - start >= 8000) {
        reject(new Error('Audience never displayed ' + selector))
      } else requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  }), selection(id))
  const metrics = async () => Object.fromEntries(await Promise.all(Object.entries(targets).map(async ([role, cdp]) => {
    const { metrics: items } = await cdp.send('Performance.getMetrics')
    return [role, Object.fromEntries(items.map(item => [item.name, item.value]))]
  })))
  const memory = async () => {
    for (const cdp of Object.values(targets)) await cdp.send('HeapProfiler.collectGarbage')
    const renderer = await metrics()
    const rss = sampleProcesses().rows.map(row => row.rss)
    return { appRssMiB: rounded(sum(rss) / 2 ** 20),
      heapMiB: Object.fromEntries(Object.entries(renderer).map(([role, m]) => [role, rounded(m.JSHeapUsedSize / 2 ** 20)])) }
  }
  const idle = async index => {
    const id = slideId(index)
    await presenter.evaluate(id => { location.hash = id }, id)
    await paintOpportunity(id)
    if (kind(index) === 'embed') {
      await audience.locator(selection(id) + ' figure[data-embed="local"] iframe[srcdoc]').waitFor({ state: 'attached', timeout: 10_000 })
    }
    if (kind(index) === 'live') {
      const deadline = Date.now() + 10_000
      let views
      do {
        views = await evaluateMain(app, ({ webContents }, url) =>
          webContents.getAllWebContents().filter(contents => !contents.isDestroyed() && contents.getURL() === url).length,
        fixtureOrigin + '/live')
        if (views < 2) await delay(100)
      } while (views < 2 && Date.now() < deadline)
      assert.equal(views, 2, 'Both native live-page renderers must reach the fixture')
    }
    await delay(smoke ? 200 : 2500)
    const initialCalls = await deckCalls()
    let previous = sampleProcesses()
    const start = previous.at
    const samples = []
    for (let elapsed = 5; elapsed <= idleSeconds; elapsed += 5) {
      await delay(Math.max(0, start + elapsed * 1000 - performance.now()))
      const next = sampleProcesses()
      samples.push(usageBetween(previous, next))
      previous = next
    }
    const byType = Object.fromEntries([...new Set(samples.flat().map(p => p.type))].map(type => [type, {
      cpuPercent: cpuRounded(sum(samples.flat().filter(p => p.type === type).map(p => p.cpuPercent)) / samples.length),
      wakeupsPerSecond: rounded(sum(samples.flat().filter(p => p.type === type).map(p => p.wakeups)) / samples.length),
    }]))
    const finalCalls = await deckCalls()
    const slotCallsPerSecond = Object.fromEntries(Object.keys(decks).map(role => [role, Object.fromEntries(
      Object.entries(finalCalls[role]).filter(([name]) => name !== 'slideMaintenanceQueries').map(([name, total]) => [name, rounded((total - initialCalls[role][name]) / idleSeconds)]),
    )]))
    return { seconds: idleSeconds, slotCallsPerSecond,
      cpuPercent: cpuRounded(sum(samples.flat().map(p => p.cpuPercent)) / samples.length),
      wakeupsPerSecond: rounded(sum(Object.values(byType).map(p => p.wakeupsPerSecond))), byType }
  }

  // Throttling itself can spend CPU in idle renderers. Take a separate warmed
  // plain-slide sample with the same app, fixture and load worker and no CDP throttle.
  if (idleOnly) {
    const warmupSeconds = 30
    await delay(warmupSeconds * 1000)
    return { throttle, warmupSeconds, changes: 0, idlePlain: await idle(0) }
  }
  const idlePlain = await idle(0)
  const idleEmbed = await idle(12)
  const idleLive = smoke ? null : await idle(24)
  await presenter.evaluate(() => { location.hash = 'speed-0' })
  await paintOpportunity(slideId(0))
  await delay(300)
  const beforeMemory = await memory()
  const before = await metrics()
  const callsBefore = await deckCalls()
  const samples = []
  for (let i = 1; i <= changes; i++) {
    await presenter.evaluate(() => { window.__speedKey = null })
    const painted = paintOpportunity(slideId(i))
    const issuedAt = performance.timeOrigin + performance.now()
    try { await presenter.keyboard.press('ArrowRight') }
    catch (error) { void painted.catch(() => {}); throw error }
    const at = await painted
    const key = await presenter.evaluate(() => window.__speedKey)
    assert.ok(Number.isFinite(key), 'The real presenter must receive a trusted ArrowRight event')
    samples.push({ kind: kind(i), ms: at - issuedAt, rendererMs: at - key })
    await delay(kind(i) === 'live' || kind(i) === 'embed' ? 700 : 100)
  }
  const after = await metrics()
  const callsAfter = await deckCalls()
  const maintenanceQueriesPerChange = Object.fromEntries(Object.keys(decks).map(role => [
    role, rounded((callsAfter[role].slideMaintenanceQueries - callsBefore[role].slideMaintenanceQueries) / changes),
  ]))
  const afterMemory = await memory()
  const metricKeys = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'LayoutCount', 'RecalcStyleCount']
  const workPerChange = Object.fromEntries(Object.keys(targets).map(role => [role, Object.fromEntries(metricKeys.map(name =>
    [name.replace('Duration', 'Ms'), rounded((after[role][name] - before[role][name]) * (name.endsWith('Duration') ? 1000 : 1) / changes)]))]))
  const pageSamples = samples.filter(s => s.kind === 'embed' || s.kind === 'live')
  const byKind = Object.fromEntries([...new Set(samples.map(s => s.kind))].map(type => [
    type, distribution(samples.filter(s => s.kind === type).map(s => s.ms)),
  ]))
  return { throttle, changes, idlePlain, idleEmbed, idleLive, latency: distribution(samples.map(s => s.ms)),
    fromKeyHandler: distribution(samples.map(s => s.rendererMs)),
    byKind, web: distribution(pageSamples.map(s => s.ms)), workPerChange, maintenanceQueriesPerChange, memory: { before: beforeMemory, after: afterMemory } }
}

function checkAgainst(report, reference) {
  assert.equal(report.host, reference.host, 'Compare measurements from the same Mac model')
  assert.equal(report.throttle, reference.throttle)
  assert.equal(report.backgroundLoad, reference.backgroundLoad)
  assert.equal(report.changes, reference.changes, 'Use a full reference run in the same mode')
  assert.equal(report.warmupSeconds, reference.warmupSeconds)
  const errors = []
  const check = (name, value, limit) => {
    assert.ok(Number.isFinite(value) && Number.isFinite(limit), 'Missing measurement for ' + name)
    if (value > limit) errors.push(name + ' was ' + value + ', budget ' + rounded(limit))
  }
  for (const field of idleOnly ? ['idlePlain'] : ['idlePlain', 'idleEmbed', 'idleLive']) {
    assert.equal(report[field].seconds, reference[field].seconds)
    const cpu = reference[field].cpuPercent
    check(field + ' CPU %', report[field].cpuPercent, cpu + Math.max(0.2, cpu * .20))
  }
  if (!idleOnly) {
    for (const [label, result, baseline] of [
      ['all', report.latency, reference.latency],
      ['plain', report.byKind.plain, reference.byKind.plain],
      ['image', report.byKind.image, reference.byKind.image],
      ['web', report.web, reference.web],
    ]) {
      assert.equal(result.n, baseline.n)
      // The frame estimate is quantised by the display's refresh interval. Allow one
      // 60 Hz frame, or 20% if slower, before treating a tail-latency change as drift.
      check(label + ' p95 (ms)', result.p95, baseline.p95 + Math.max(1000 / 60, baseline.p95 * .20))
    }
  }
  for (const [role, calls] of Object.entries(report.idlePlain.slotCallsPerSecond)) {
    check(role + ' idle page-follow queries/s', calls.__twPageFollowSlot, 0)
    check(role + ' shared-state reads/s', calls.sharedStateReads, 0.6)
    if (role === 'presenter') check('presenter idle native-page queries/s', calls.__twLivePageSlot, 0)
  }
  assert.deepEqual(errors, [], 'Presenting performance regressed against ' + reference.head)
}

await using scratch = createAppScratch()
const sampleApp = makeMacProcessSampler(scratch.root)
const vault = join(scratch.root, 'vault')
const outline = join(vault, 'synthetic-speed', 'synthetic-speed-outline.md')
mkdirSync(scratch.userData)
writeFileSync(join(scratch.userData, 'config.json'), JSON.stringify({ vaultRoot: vault }))
const stress = new Worker(`
  const { workerData } = require('node:worker_threads');
  const words = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    const end = performance.now() + workerData;
    while (performance.now() < end) Math.sqrt(Math.random());
    Atomics.wait(words, 0, 0, 10);
  }
`, { eval: true, workerData: 40 })
try {
  await new Promise((ready, reject) => server.listen(0, '127.0.0.1', ready).once('error', reject))
  const addr = '127.0.0.1:' + server.address().port
  const source = await writeTalk(outline, 'http://' + addr)
  const executablePath = historical ? createRequire(join(repo, 'package.json'))('electron') : undefined
  const { app, page: editor } = await launchApp({ scratch, executablePath, timeout: 60_000,
    args: [repo, '--use-mock-keychain', '--mute-audio'], env: { ...process.env, TW_E2E_LIVE_PAGE_ALLOW: addr } })
  await openTalkByTitle(editor, title, { timeout: 45_000 })
  const reply = await editor.evaluate(({ outline, source }) => window.tw.talk.present(outline, source, 'presenter'), { outline, source })
  assert.equal(reply.success, true, JSON.stringify(reply))
  const presenter = await waitForDeckWindow(app, 'presenter')
  await presenter.locator('#presenterAudienceApp').evaluate(button => button.click())
  const audience = await waitForDeckWindow(app, 'audience', { session: deckSession(presenter) })
  const windows = await evaluateMain(app, ({ BrowserWindow }, editorUrl) => BrowserWindow.getAllWindows().map(w => {
    const url = new URL(w.webContents.getURL() || 'about:blank')
    const role = url.searchParams.has('presenter') ? 'presenter' :
      url.searchParams.has('audience') ? 'audience' : url.href === editorUrl ? 'editor' : null
    if (role === 'presenter') w.setContentSize(1220, 750)
    if (role === 'audience') w.setContentSize(1024, 840)
    w.webContents.setAudioMuted(true)
    return { visible: w.isVisible(), role }
  }), editor.url(), { retry: false })
  assert.deepEqual(windows.flatMap(w => w.role ?? []).sort(), ['audience', 'editor', 'presenter'])
  assert.ok(windows.every(w => !w.visible), 'All Electron windows must stay hidden')
  assert.equal(await audience.locator('.slide[data-id^="speed-"]').count(), 136, 'All authored slides compiled')
  assert.ok(await audience.locator('[data-id="speed-1"] img').count() >= 4, 'The image slide must contain the four fixture images')
  assert.equal(await audience.locator('[data-id="speed-12"] figure[data-embed="local"] iframe[data-embed-doc]').count(), 1)
  assert.equal(await audience.locator('[data-id="speed-24"] iframe[data-embed-url]').count(), 1)
  assert.equal(await audience.locator('[data-id="speed-44"] video').count(), 1)
  assert.equal(await audience.locator('[data-id="speed-2"] aside.notes').count(), 1)
  const loadBefore = loadavg()
  const data = await measure(app, editor, presenter, audience, 'http://' + addr, () => sampleApp(app.process().pid))
  const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
    host: execFileSync('sysctl', ['-n', 'hw.model'], { encoding: 'utf8' }).trim(),
    backgroundLoad: 'one worker, 40 ms busy / 10 ms waiting', loadBefore, loadAfter: loadavg(), ...data }
  const json = JSON.stringify(report, null, 2)
  if (output) { mkdirSync(dirname(resolve(output)), { recursive: true }); writeFileSync(output, json + '\n') }
  console.log(json)
  if (reference) checkAgainst(report, reference)
} finally {
  server.closeAllConnections()
  server.close()
  await stress.terminate()
}
