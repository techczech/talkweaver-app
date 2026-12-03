// A web page on a slide (`[Embed: https://…]`): what the compiler emits for it, and how main makes the
// audience window's copy follow the presenter pane's scrolling (src/main/remote-page-follow.ts).
//   - compile: a remote web page gets the remote sandbox (its own origin, no pop-ups, no top
//     navigation); a video player and a local page keep their markup; the "Open <host> ↗" link is an
//     ordinary link to the address exactly as written (query and fragment kept), on the slide and on
//     the published page; an address that is not http(s) is never a remote frame;
//   - follow: a matching active surface, the audience viewport, and exact pixel offsets.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { runInNewContext } from 'node:vm'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareSource } from '../compiler/scripts/lib/08-source-adapters.mjs'
import { extractSlides, extractStyles } from '../compiler/scripts/lib/04-html-extraction.mjs'
import { buildShareHtml } from '../compiler/scripts/lib/09-output-builders.mjs'
import { EMBED_SANDBOX_REMOTE } from '../compiler/scripts/lib/embed-frame.mjs'
import { FOLLOW_SLOT_SCRIPT, followPairedPageFrames } from '../src/main/remote-page-follow.ts'
import { pageScrollFollower, READ_PAGE_SCROLL, READ_SAVED_VIEW_SCROLL } from '../src/main/page-scroll-follow.ts'
import { scrollFraction, scrollToScript } from '../src/main/live-page-whole-capture.ts'

let passed = 0
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ok  ${name}`) } catch (err) { console.error(`  FAIL ${name}`); throw err }
}

const dir = mkdtempSync(join(tmpdir(), 'tw-remote-page-'))
process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
const LANGUAGE_LOG = 'https://languagelog.ldc.upenn.edu/nll/?p=60956'
const QUERY_FRAGMENT = 'https://example.org/a?x=1&y=two#sec-2'
writeFileSync(join(dir, 'page.html'), '<!doctype html><title>Local</title><body>LOCAL-MARKER</body>')
const outline = `---\ntitle: Remote\nauto_title_slide: false\nauto_thanks_slide: false\n---\n\n### Log {id=log}\n\n[Embed: ${LANGUAGE_LOG}]\n\n### Query {id=query}\n\n[Embed: ${QUERY_FRAGMENT}]\n\n### Video {id=video}\n\n[Embed: https://www.youtube.com/watch?v=dQw4w9WgXcQ]\n\n### Local {id=local}\n\n[Embed: page.html]\n\n### Script {id=script}\n\n[Embed: javascript:alert(1)]\n`
const outlinePath = join(dir, 'remote-outline.md')
writeFileSync(outlinePath, outline)
const model = await prepareSource(outlinePath, outline, null, statSync(outlinePath), {}, {})
const slides = extractSlides(model.fullHtml)
const figure = (id) => (slides.find((s) => s.id === id)?.html.match(/<figure class="slide-embed[\s\S]*?<\/figure>/) ?? [''])[0]
const sandboxOf = (html) => /<iframe[^>]*\ssandbox="([^"]*)"/.exec(html)?.[1] ?? null

await test('a remote web page runs in the remote sandbox: no pop-ups, no top navigation, no downloads', () => {
  for (const id of ['log', 'query']) {
    assert.equal(sandboxOf(figure(id)), EMBED_SANDBOX_REMOTE.join(' '), id)
    assert.ok(!/allow-top-navigation|allow-popups|allow-downloads/.test(figure(id)), id)
  }
})

await test('a video player and a local page keep their own markup', () => {
  const video = figure('video')
  assert.ok(video.includes('data-embed-video="1"') && sandboxOf(video) === null, 'the video player is not given the page sandbox')
  assert.ok(!video.includes('embed-open-link'), 'and has no Open link (the player has its own)')
  const local = figure('local')
  assert.ok(local.includes('data-embed="local"') && sandboxOf(local) === 'allow-scripts allow-forms', 'the local page keeps its opaque sandbox')
  assert.ok(model.fullHtml.includes('LOCAL-MARKER') || local.includes('LOCAL-MARKER'), 'and its bytes are inlined')
})

await test('the Open link is an ordinary link to the address as written, query and fragment kept', () => {
  const href = (html) => /<a class="embed-open-link" href="([^"]*)" target="_blank" rel="noopener noreferrer">([^<]*)</.exec(html)
  const log = href(figure('log'))
  assert.equal(log[1], LANGUAGE_LOG)
  assert.equal(log[2], 'Open languagelog.ldc.upenn.edu ↗')
  assert.equal(href(figure('query'))[1].replace(/&amp;/g, '&'), QUERY_FRAGMENT)
  const share = buildShareHtml({ title: 'Remote', slug: 'remote', includeNotes: false, license: null, styles: extractStyles(model.fullHtml), slides })
  const links = [...share.matchAll(/<a class="embed-open-link" href="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&'))
  assert.deepEqual(links, [LANGUAGE_LOG, QUERY_FRAGMENT], 'the published page carries the same two links')
})

await test('an address that is not http(s) is never a remote frame or a link', () => {
  const html = figure('script')
  assert.ok(!/<iframe[^>]*(?:data-src|src)="javascript:/i.test(html), html)
  assert.ok(!html.includes('embed-open-link'), html)
})

// Review finding (2026-10-27): a page whose address merely CONTAINS a player path was drawn as a video
// player: no sandbox, no Open link. Only the player at its own https origin, at its own endpoint, is one.
const LOOKALIKES = [
  'https://attacker.example/youtube-nocookie.com/embed/x',
  'https://attacker.example/x?u=player.vimeo.com/video/x',
  'https://attacker.example/#youtube-nocookie.com/embed/x',
  'http://www.youtube-nocookie.com/embed/x',
  'https://www.youtube-nocookie.com.attacker.example/embed/x',
  'https://player.vimeo.com.attacker.example/video/x',
  'https://user@player.vimeo.com/video/x',
  'https://www.youtube-nocookie.com/embed/abc%2F..%2F..%2Fx',
  'https://www.youtube-nocookie.com:8443/embed/x',
  'https://evil.player.vimeo.com/video/x',
]
const LEGITIMATE = {
  watch: ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s', /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?t=42s&amp;enablejsapi=1$/],
  short: ['https://youtu.be/dQw4w9WgXcQ?si=abc', /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?si=abc&amp;enablejsapi=1$/],
  nocookie: ['https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=30', /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?start=30&amp;enablejsapi=1$/],
  vimeo: ['https://vimeo.com/76979871#t=30', /^https:\/\/player\.vimeo\.com\/video\/76979871$/],
}
const hostileOutline = `---\ntitle: Lookalikes\nauto_title_slide: false\nauto_thanks_slide: false\n---\n\n${LOOKALIKES.map((url, i) => `### Embed ${i} {id=embed-${i}}\n\n[Embed: ${url}]\n\n### Bare ${i} {id=bare-${i}}\n\n${url}\n`).join('\n')}\n${Object.entries(LEGITIMATE).map(([id, [url]]) => `### ${id} {id=${id}}\n\n[Embed: ${url}]\n`).join('\n')}`
const hostilePath = join(dir, 'lookalike-outline.md')
writeFileSync(hostilePath, hostileOutline)
const hostileSlides = extractSlides((await prepareSource(hostilePath, hostileOutline, null, statSync(hostilePath), {}, {})).fullHtml)
const hostileFigure = (id) => (hostileSlides.find((s) => s.id === id)?.html.match(/<figure class="slide-embed[\s\S]*?<\/figure>/) ?? [''])[0]

await test('an address that only contains a player path is a web page: sandboxed, with its Open link', () => {
  LOOKALIKES.forEach((url, i) => {
    for (const id of [`embed-${i}`, `bare-${i}`]) {
      const html = hostileFigure(id)
      assert.ok(html, `${id} (${url}) compiles to an embed`)
      assert.ok(!html.includes('data-embed-video'), `${id} (${url}) is not marked as a video player: ${html}`)
      assert.ok(!html.includes('slide-embed-video'), `${id} (${url}) is not drawn as a video player`)
      assert.equal(sandboxOf(html), EMBED_SANDBOX_REMOTE.join(' '), `${id} (${url}) runs in the remote sandbox`)
      assert.ok(html.includes('class="embed-open-link"'), `${id} (${url}) keeps its Open link`)
    }
  })
})

await test('a real YouTube or Vimeo address still becomes its player, query kept', () => {
  for (const [id, [url, player]] of Object.entries(LEGITIMATE)) {
    const html = hostileFigure(id)
    const src = /<iframe data-src="([^"]*)"/.exec(html)?.[1] ?? ''
    assert.match(src, player, `${id} (${url}) → ${src}`)
    assert.ok(html.includes('data-embed-video="1"') && sandboxOf(html) === null && !html.includes('embed-open-link'), `${id} stays a player: ${html}`)
  }
})

await test('a page answer is used only when it is four finite numbers', () => {
  assert.deepEqual(scrollFraction([0, 500, 0, 1000]), { fx: 0, fy: 0.5 })
  assert.deepEqual(scrollFraction([0, 5000, 0, 1000]), { fx: 0, fy: 1 })
  assert.deepEqual(scrollFraction([0, -3, 0, 1000]), { fx: 0, fy: 0 })
  assert.deepEqual(scrollFraction([10, 10, 0, 0]), { fx: 0, fy: 0 })
  for (const hostile of [null, undefined, 'x', {}, [1, 2, 3], [1, 2, 3, 4, 5], [1, '2', 3, 4], [1, NaN, 3, 4], [1, Infinity, 3, 4], [{ toString: () => '1' }, 0, 0, 0]]) {
    assert.equal(scrollFraction(hostile), null, JSON.stringify(hostile))
  }
})

await test('the script main sends carries only numbers it formatted and clamped', () => {
  assert.match(scrollToScript(0.25, 0.5), /scrollTo\(Math\.round\(0\.25000 \* .*\), Math\.round\(0\.50000 \* .*\)\)/)
  assert.ok(scrollToScript(7, -2).includes('1.00000') && scrollToScript(7, -2).includes('0.00000'))
  assert.ok(scrollToScript(NaN, Infinity).includes('0.00000'))
  assert.ok(!/[`'"]/.test(scrollToScript(0.1, 0.2).replace(/document\.scrollingElement/g, '')), 'no string literal in the script')
})

// Fake windows expose the same top-level reports and direct frames as the paired decks.
const NAME = 'tw-page-copy-1-0'
const descriptor = (kind, width = 800, height = 600, frame = 0) => ({
  key: kind === 'saved' ? 'tw-page-copy-1-saved-0' : NAME, kind, width, height, frame
})
const frame = (name, url, answer) => ({
  name, url, answer, scripts: [], processId: 10, routingId: 11,
  async executeJavaScript(code) {
    this.scripts.push(code)
    if (code === READ_PAGE_SCROLL) return typeof this.answer === 'function' ? this.answer() : this.answer
    return this.run?.(code) ?? this.reached
  }
})
const contents = (info, frames = [], answer) => {
  const events = new Map()
  return {
    info, answer, scripts: [], slotReads: 0, destroyed: false, mainFrame: { frames }, ipc: new EventEmitter(),
    isDestroyed() { return this.destroyed },
    on(event, callback) { events.set(event, callback) },
    removeListener(event) { events.delete(event) },
    navigate() { events.get('did-frame-navigate')?.() },
    async executeJavaScript(code) {
      if (code === FOLLOW_SLOT_SCRIPT) { this.slotReads++; return this.info }
      this.scripts.push(code)
      return code.endsWith(READ_SAVED_VIEW_SCROLL + ' : false') ? this.answer : this.reached
    }
  }
}
const clock = () => {
  let fn = null
  const deadlines = new Set()
  const timers = {
    setInterval(cb, ms) { assert.equal(ms, 200); fn = cb; return 1 },
    clearInterval() { fn = null },
    setTimeout(cb) { deadlines.add(cb); return cb },
    clearTimeout(cb) { deadlines.delete(cb) }
  }
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const expire = async () => {
    for (const cb of deadlines) { deadlines.delete(cb); cb() }
    await settle()
  }
  return { timers, settle, expire, tick: async () => { fn?.(); await settle() }, running: () => fn !== null }
}
const writes = page => page.scripts.filter(code => code.includes("behavior: 'instant'"))

await test('the paired decks sleep on plain slides and wake only for the top deck frame', async () => {
  const c = clock()
  const positions = [[[], 0, 512]]
  const p = frame('tw-remote-pane', LANGUAGE_LOG, positions)
  const a = frame(NAME, LANGUAGE_LOG)
  a.reached = positions
  const presenter = contents(false, [p])
  const audience = contents(false, [a])
  const stop = followPairedPageFrames(presenter, audience, c.timers)
  await c.tick()
  await c.tick()
  assert.equal(presenter.slotReads, 1, 'no periodic IPC after an explicit inactive report')
  assert.equal(audience.slotReads, 1)
  assert.equal(c.running(), false)

  presenter.info = audience.info = descriptor('remote')
  presenter.ipc.emit('present:page-activity', { senderFrame: p })
  assert.equal(c.running(), false, 'an iframe cannot wake the deck follower')
  presenter.ipc.emit('present:page-activity', { senderFrame: presenter.mainFrame })
  await c.tick()
  assert.equal(writes(a).length, 1, 'the next active page follows')
  presenter.info = audience.info = false
  await c.tick()
  assert.equal(c.running(), false, 'leaving the page stops the interval again')
  stop()
  presenter.ipc.emit('present:page-activity', { senderFrame: presenter.mainFrame })
  assert.equal(c.running(), false, 'stopping the pair removes the wake listener')
})

await test('a growing audience page retries the clamped scroll until within one pixel', async () => {
  const c = clock()
  const follow = pageScrollFollower(c.timers)
  const tree = { children: [] }
  let maxScroll = 120
  let y = 0
  let writes = 0
  const context = { document: { documentElement: tree }, scrollX: 0, get scrollY() { return y },
    window: { scrollTo({ top }) { y = Math.min(top, maxScroll); writes++ } } }
  const pair = { key: 'page', current: () => true,
    read: async () => [[[], 0, 500]],
    write: async code => runInNewContext(code, context) }
  await follow(pair)
  assert.equal(y, 120)
  maxScroll = 499
  await follow(pair)
  assert.equal(y, 499)
  maxScroll = 650
  await follow(pair)
  assert.equal(writes, 2, 'the audience is already within one pixel')
})

await test('a composed capture follows scrolling that happened before the first sample', async () => {
  class Element {
    children = []
    scrollLeft = 0
    scrollTop = 0
    constructor(parentElement = null) {
      this.parentElement = parentElement
      parentElement?.children.push(this)
    }
    scrollTo({ left, top }) { this.scrollLeft = left; this.scrollTop = top }
    addEventListener() {}
  }
  const makeCapture = () => {
    const strip = new Element()
    const scroller = new Element(new Element(strip))
    strip.querySelectorAll = () => [scroller]
    const context = { window: { __twPageFollowSavedSurface: () => strip }, Element }
    return { strip, scroller, execute: async code => runInNewContext(code, context) }
  }
  const source = makeCapture()
  const target = makeCapture()
  source.strip.scrollLeft = 432
  source.scroller.scrollTop = 410
  const follow = pageScrollFollower(clock().timers)
  const pair = { key: 'capture', savedView: true, current: () => true, read: source.execute, write: target.execute }
  await follow(pair)
  assert.equal(target.strip.scrollLeft, 432)
  assert.equal(target.scroller.scrollTop, 410)
  source.scroller.scrollTop = 0
  await follow(pair)
  assert.equal(target.scroller.scrollTop, 0, 'the next sample also follows returning to the top')
})

for (const stage of ['slot', 'resize', 'read', 'write', 'navigation']) {
  await test(`a dropped ${stage} reply leaves following available on the next tick`, async () => {
    const c = clock()
    const p = frame('pane', LANGUAGE_LOG, [[[], 0, 500]])
    const a = frame(NAME, LANGUAGE_LOG)
    if (stage === 'navigation') { p.url += '#next'; a.run = () => new Promise(() => {}) }
    a.reached = [[[], 0, 500]]
    const presenter = contents(stage === 'resize' ? descriptor('remote', 500, 325) : descriptor('remote'), [p])
    const audience = contents(descriptor('remote'), [a])
    const original = presenter.executeJavaScript
    if (stage === 'slot' || stage === 'resize') {
      presenter.executeJavaScript = code => (code === FOLLOW_SLOT_SCRIPT) === (stage === 'slot')
        ? new Promise(() => {}) : original.call(presenter, code)
    }
    if (stage === 'read') p.answer = () => new Promise(() => {})
    if (stage === 'write') a.run = () => new Promise(() => {})
    const stop = followPairedPageFrames(presenter, audience, c.timers)
    await c.tick()
    await c.expire()
    presenter.executeJavaScript = original
    presenter.info = descriptor('remote')
    p.answer = [[[], 0, 500]]
    delete a.run
    await c.tick()
    if (stage === 'navigation') {
      assert.equal(a.scripts.filter(code => code.includes('location.replace')).length, 1,
        'a lost reply cannot prove the request was never sent')
    }
    assert.equal(writes(a).length, stage === 'write' ? 2 : 1)
    stop()
  })
}

for (const [kind, url] of [['remote', LANGUAGE_LOG], ['local', 'about:srcdoc'], ['saved', null]]) {
  await test(`${kind} follows pixel offsets within the audience viewport`, async () => {
    const positions = kind === 'saved' ? [[[], 0, 512]] : [[[], 12, 512], [[1, 3], 4, 88]]
    const p = frame('tw-remote-pane', url, positions)
    const a = frame(NAME, url)
    a.reached = positions
    const decoy = frame('tw-page-copy-1-1', url)
    const presenter = contents(descriptor(kind, 500, 325), url ? [p] : [], positions)
    const audience = contents(descriptor(kind, 800, 600, 1), url ? [decoy, a] : [])
    audience.reached = positions
    const destination = url ? a : audience
    const c = clock()
    const stop = followPairedPageFrames(presenter, audience, c.timers)
    await c.tick()
    assert.match(presenter.scripts.at(-1), /800, 600/)
    assert.equal(writes(destination).length, 0)
    presenter.info = descriptor(kind)
    await c.tick()
    assert.equal(writes(destination).length, 1)
    assert.ok(writes(destination)[0].includes(JSON.stringify(positions)))
    assert.equal(decoy.scripts.length, 0, 'another embed at the same URL is untouched')
    await c.tick()
    assert.equal(writes(destination).length, 1, 'an unchanged source leaves audience interaction alone')
    audience.navigate()
    await c.tick()
    assert.equal(writes(destination).length, 2, 'a replacement document is brought up to date')
    stop()
    assert.equal(c.running(), false)
  })
}

await test('only the current paired documents accept valid numeric scroll positions', async () => {
  const c = clock()
  const source = frame('tw-remote-pane', LANGUAGE_LOG, [['bad path', 0, 500]])
  const target = frame(NAME, LANGUAGE_LOG)
  target.reached = [[[], 0, 500]]
  const presenter = contents(descriptor('remote'), [source])
  const audience = contents(descriptor('remote'), [target])
  followPairedPageFrames(presenter, audience, c.timers)
  await c.tick()
  assert.equal(writes(target).length, 0)

  let finish
  source.answer = () => new Promise(resolve => { finish = resolve })
  await c.tick()
  audience.navigate()
  finish([[[], 0, 500]])
  await c.settle()
  assert.equal(writes(target).length, 0, 'a read outstanding during navigation is dropped')

  source.answer = [[[], 0, 500]]
  target.url = QUERY_FRAGMENT
  await c.tick()
  assert.equal(writes(target).length, 0, 'a different page in the right slot is left alone')
  source.url = QUERY_FRAGMENT
  await c.tick()
  assert.equal(writes(target).length, 1)
  audience.destroyed = true
  await c.tick()
  assert.equal(c.running(), false)
})

await test('only the matched iframe follows a same-origin route and an opaque widget follows its fragment', async () => {
  for (const [kind, before, after] of [
    ['remote', LANGUAGE_LOG, new URL('/other?step=2#part', LANGUAGE_LOG).href],
    ['local', 'about:srcdoc', 'about:srcdoc#part']
  ]) {
    const c = clock()
    const p = frame('pane', after, [[[], 0, 350]])
    const a = frame(NAME, before)
    const decoy = frame('decoy', before)
    a.reached = [[[], 0, 350]]
    const requests = []
    const location = {
      href: before,
      replace(url) { requests.push(url) },
      set hash(value) { requests.push('about:srcdoc' + value) }
    }
    const window = {}
    a.run = code => code.includes('behavior:') ? a.reached : runInNewContext(code, { location, window, Symbol })
    const presenter = contents(descriptor(kind), [p])
    const audience = contents(descriptor(kind, 800, 600, 1), [decoy, a])
    const stop = followPairedPageFrames(presenter, audience, c.timers)
    await c.tick()
    assert.deepEqual(requests, [after])
    assert.equal(writes(a).length, 0, 'do not write scroll while issuing navigation')
    if (kind === 'remote') {
      await c.tick()
      assert.deepEqual(requests, [after], 'do not repeatedly restart a slow navigation')
    }
    assert.equal(decoy.scripts.length, 0)
    const beforeArrival = writes(a).length
    a.url = location.href = after
    audience.navigate()
    await c.tick()
    assert.equal(writes(a).length, beforeArrival + 1, 'the matching address also receives the scroll position')
    p.url = 'https://other.example/route'
    await c.tick()
    assert.deepEqual(requests, [after], 'a different origin receives no mirrored navigation')
    if (kind === 'remote') {
      p.url = 'https://user@' + new URL(after).hostname + '/route'
      await c.tick()
      assert.deepEqual(requests, [after], 'addresses with user info are refused')
    }
    stop()
  }
})

await test('audience URL rewrites and redirects do not repeat a presenter navigation', async () => {
  const actual = {}
  for (const landing of ['replaceState', 'redirect']) {
    const c = clock()
    const source = frame('pane', LANGUAGE_LOG, [[[], 0, 350]])
    const presenter = contents(descriptor('remote'), [source])
    const audience = contents(descriptor('remote'))
    const requested = []
    const scrolled = []
    function land(url, initial = false) {
      const target = frame(NAME, !initial && landing === 'redirect' ? new URL('/redirected', url).href : url)
      audience.mainFrame.frames[0] = target
      let y = 0
      const location = {
        get href() { return target.url },
        replace(next) { requested.push(next); land(next) }
      }
      const window = { scrollTo({ top }) { y = top; scrolled.push(top) } }
      const context = { window, location, URL,
        history: { replaceState(_state, _title, url) { target.url = url.href } },
        document: { documentElement: {} }, scrollX: 0, get scrollY() { return y } }
      target.run = code => runInNewContext(code, context)
      if (!initial && landing === 'replaceState') {
        runInNewContext(`const here = new URL(location.href);
          here.searchParams.set('copy', String(Math.random()));
          history.replaceState(null, '', here)`, context)
      }
      audience.navigate()
    }
    land(LANGUAGE_LOG, true)
    const stop = followPairedPageFrames(presenter, audience, c.timers)
    await c.tick()
    scrolled.length = 0
    const first = new URL('/route?copy=presenter', LANGUAGE_LOG).href
    const second = new URL('/another?copy=presenter', LANGUAGE_LOG).href
    for (const [url, y] of [[first, 560], [second, 710]]) {
      source.url = url
      source.answer = [[[], 0, y]]
      presenter.navigate()
      for (let tick = 0; tick < 4; tick++) await c.tick()
    }
    actual[landing] = { requested: requested.map(url => new URL(url).pathname), scrolled }
    stop()
  }
  const expected = { requested: ['/route', '/another'], scrolled: [560, 710] }
  assert.deepEqual(actual, { replaceState: expected, redirect: expected })
})

console.log(`PASS ${passed} remote and paired page checks.`)
