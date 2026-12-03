import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { buildDeckHtmlFromModel } from '../compiler/scripts/lib/07-assembly.mjs'
import { buildShareHtml } from '../compiler/scripts/lib/09-output-builders.mjs'
import { createPresenterSlideReporter, presenterLiveSlideState } from '../src/preload/present-live-state.ts'
import { parsePresenterMessage } from '../worker/protocol.ts'

// Node compiles the portable deck. Bundle the Worker module as it ships to resolve its
// Worker-style extensionless imports in this Node-driven browser check.
const { outputFiles: [worker] } = await build({
  entryPoints: [fileURLToPath(new URL('../worker/session-state.ts', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'esm',
})
const { createSession, openPoll, pollStateFor, publishSlideState, voteInPoll } =
  await import('data:text/javascript;base64,' + Buffer.from(worker.contents).toString('base64'))

const shots = process.env.TW_LOOK_AHEAD_SHOTS
const shell = process.env.TW_HEADLESS_SHELL
const fixture = 'https://look-ahead.example.test'
const titles = ['Harbour wall', 'West cove', 'Back at the steps']
const slides = titles.map((title, index) => ({
  id: 'slide-' + (index + 1), title,
  blocks: [
    { type: 'paragraph', text: ['Meet on the steps.', 'Follow the dry ridge.', 'Compare your sketches.'][index] },
    ...(index === 0 ? [{
      type: 'image', alt: 'Marker on the wall',
      src: 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2220%22 height=%2220%22/%3E',
    }] : []),
  ],
  notes: { html: '<p>' + [titles[index], 'Pause here and ask the group what they can see.'].join('</p><p>') + '</p>' },
}))
const deck = await buildDeckHtmlFromModel({ title: 'Reading a rocky shore', slides })
const share = (venue) => buildShareHtml({
  title: 'Reading a rocky shore', slug: 'look-ahead', liveTalkSlug: 'look-ahead',
  workerBaseUrl: 'https://live.example.test', venue, styles: '',
  slides: slides.map(slide => ({
    html: '<section class="slide" data-id="' + slide.id + '"><div class="slide-content"><h1>' + slide.title + '</h1></div></section>',
    notes: '',
  })),
})
const live = createSession({
  sessionId: 'test-session', shortId: 'test', talkSlug: 'look-ahead', createdAt: Date.now(), expiresAt: Date.now() + 60_000,
})
const browser = await chromium.launch({ headless: true, ...(shell ? { executablePath: shell } : {}) })
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  context.setDefaultTimeout(8000)
  const errors = []
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)))
  await context.route(fixture + '/**', route => {
    const path = new URL(route.request().url()).pathname
    const body = path === '/deck' ? deck : share(path === '/venue')
    return route.fulfill({ contentType: 'text/html', body })
  })
  await context.addInitScript(() => {
    if (location.pathname === '/deck') {
      // Keep the actual recovery callback available so a missed event can be tested without waiting.
      const setInterval = window.setInterval
      window.setInterval = function (callback, delay, ...args) {
        if (delay === 2000 && callback.name === 'restoreStoredState') window.recoverDeckState = callback
        return setInterval.call(this, callback, delay, ...args)
      }
      window.addEventListener('storage', event => {
        if (window.deferDeckStorageEvents && event.key?.endsWith(':browser:state')) event.stopImmediatePropagation()
      }, true)
      if (!location.search.includes('presenter=1')) return
      window.twLivePollBridge = {
        onStatus: callback => { window.setTalkStatus = callback },
        onState: callback => { window.setPollState = callback },
        onOperation() {}, onInstant: callback => { window.setInstantSlide = callback }, onJoin() {},
        action: async action => {
          window.liveControls.push(action)
          if (action.type === 'poll.open') {
            const { type, ...poll } = action.poll
            window.setPollState({ ...poll, type: 'poll.state', pollType: type, slideId: 'slide-1', open: true, revealed: false })
          }
          return { success: true, status: 'confirmed' }
        },
      }
      window.liveControls = []
      window.projectorMessages = []
      const Channel = window.BroadcastChannel
      window.BroadcastChannel = class extends Channel {
        postMessage(message) {
          window.projectorMessages.push(message)
          return super.postMessage(message)
        }
      }
      return
    }
    window.receivedLive = []
    window.sentLive = []
    window.fetch = async () => ({ ok: true, json: async () => ({ live: true, sessionId: 'test-session' }) })
    window.WebSocket = class {
      static OPEN = 1
      readyState = 1
      constructor(url) {
        window.followSocket = this
        window.followUrl = url
        queueMicrotask(() => {
          this.onopen?.()
          this.emit({ type: 'session.hello', protocol: 2, expiresAt: Date.now() + 60_000 })
        })
      }
      send(raw) {
        const message = JSON.parse(raw)
        window.sentLive.push(message)
        if (message.type === 'session.sync') queueMicrotask(() => this.emit({
          type: 'session.snapshot', protocol: 2, sessionId: 'test-session', syncId: message.syncId,
          expiresAt: Date.now() + 60_000, slideState: null, polls: [], receipts: [],
        }))
        if (message.type === 'session.ping') this.emit({ type: 'session.pong', nonce: message.nonce })
      }
      close() { this.readyState = 3 }
      emit(message) {
        window.receivedLive.push(message)
        this.onmessage?.({ data: JSON.stringify(message) })
      }
    }
  })
  const presenter = await context.newPage()
  const projector = await context.newPage()
  const phone = await context.newPage()
  const venue = await context.newPage()
  await presenter.goto(fixture + '/deck?presenter=1&session=browser#slide-1')
  await projector.goto(fixture + '/deck?audience=1&session=browser#slide-1')
  await phone.setViewportSize({ width: 390, height: 844 })
  await phone.goto(fixture + '/phone')
  await venue.goto(fixture + '/venue')
  await Promise.all([phone, venue].map(page => page.waitForFunction(() => window.followSocket && window.sentLive.some(message => message.type === 'session.sync'))))
  assert.equal(await venue.evaluate(() => new URL(window.followUrl).searchParams.get('kind')), 'screen')
  assert.equal(await phone.evaluate(() => new URL(window.followUrl).searchParams.get('kind')), null)
  assert.deepEqual(errors, [], 'the compiled pages booted without script errors')
  await presenter.evaluate(() => window.setTalkStatus('live'))
  const get = id => presenter.locator('#' + id)
  const waitForPictures = (...ids) => presenter.waitForFunction(ids => ids.every(id => {
    const frame = document.getElementById(id)?.querySelector('iframe:not(.preview-incoming):not(.preview-outgoing)')
    return frame?.contentDocument?.querySelector('.stage > .slide') && frame.style.transform !== ''
  }), ids)
  const active = page => page.locator('#stage > .slide.active').getAttribute('data-id')
  const relay = async (value) => {
    const parsed = parsePresenterMessage(JSON.stringify({ type: 'slide.publish', ...value }))
    assert.equal(parsed?.type, 'slide.publish')
    const { type, ...state } = parsed
    const message = publishSlideState(live, state)
    await phone.evaluate(value => window.followSocket.emit(value), message)
    await venue.evaluate(value => window.followSocket.emit(value), message)
  }
  // Use the presenter's real reporter and send each observed state through the same
  // Worker reducer to both clients, including any state published during browsing.
  let currentProjection = null
  let traffic = Promise.resolve()
  const reporter = createPresenterSlideReporter(() => currentProjection, value => {
    traffic = traffic.then(() => relay(value))
  })
  await presenter.exposeFunction('recordSlideProjection', ({ hash, slideId, dataset }) => {
    currentProjection = presenterLiveSlideState(hash, { dataset: { id: slideId } }, dataset)
    reporter.report()
    return traffic
  })
  await presenter.evaluate(() => {
    const report = () => window.recordSlideProjection({
      hash: location.hash, slideId: document.querySelector('#stage > .slide.active').dataset.id,
      dataset: { ...document.documentElement.dataset },
    })
    const observer = new MutationObserver(report)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: [
      'data-tw-live-reveal', 'data-tw-live-focus', 'data-tw-live-lightbox', 'data-tw-live-talk-qr', 'data-tw-live-quick-poll-id',
    ] })
    window.addEventListener('hashchange', report)
    window.addEventListener('tw-look-ahead-show', report)
    window.flushSlideProjection = report
    return report()
  })
  const flushSlideProjection = () => presenter.evaluate(() => window.flushSlideProjection())
  await get('navQuickPoll').click()
  await get('quickPollQuestion').fill('Which landmark did you spot first?')
  await presenter.locator('[data-quick-poll-preset="Yes|No"]').click()
  await presenter.locator('[data-quick-poll-visibility="held"]').click()
  await get('presenterLookAhead').click()
  assert.equal(await get('presenterQuickPollCompose').isVisible(), false, 'the draft stays out of the private workspace')
  await presenter.keyboard.press('Escape')
  assert.equal(await get('presenterQuickPollCompose').isVisible(), true)
  assert.equal(await get('quickPollQuestion').inputValue(), 'Which landmark did you spot first?')
  assert.equal(await presenter.locator('[data-quick-poll-visibility="held"]').getAttribute('aria-pressed'), 'true')
  await get('quickPollOpen').click()
  const definition = await presenter.evaluate(() => window.liveControls.find(action => action.type === 'poll.open').poll)
  openPoll(live, { ...definition, slideId: 'slide-1' })
  const poll = pollStateFor(live, live.polls[definition.pollId], 'audience')
  await phone.evaluate(value => window.followSocket.emit(value), poll)
  await venue.evaluate(value => window.followSocket.emit(value), poll)
  await get('twStartTimerBtn').click()
  await get('twDurationSetter').locator('[data-minutes="15"]').click()
  await get('twStartTimerBtn').click()
  const projectorUpdateCount = () => presenter.evaluate(() => window.projectorMessages
    .filter(message => message.state || (message.command !== 'look-room-lock' && !(message.command === 'video-playback' && message.heartbeat))).length)
  const messageCount = await projectorUpdateCount()
  await get('presenterLookAhead').click()
  const expectRoom = async (privateSlide) => {
    await presenter.waitForFunction(number =>
      document.getElementById('presenterLookShow').textContent.includes('Show slide ' + number + ' '), privateSlide)
    await flushSlideProjection()
    assert.deepEqual(await Promise.all([projector, phone, venue].map(active)), ['slide-1', 'slide-1', 'slide-1'])
  }
  assert.ok(await projector.locator('#stage > .slide.active figure img').count(), 'the held slide has a zoomable picture')
  for (const [key, number] of [['PageDown', 2], ['ArrowRight', 3], ['ArrowLeft', 2], ['Home', 1], ['End', 3], ['z', 3], ['PageUp', 2]]) {
    await projector.keyboard.press(key)
    // The room must stay put even before the presenter could repair any unexpected state.
    assert.equal(await active(projector), 'slide-1', key + ' changed the projector')
    await expectRoom(number)
  }
  for (const [key, number] of [['MediaTrackNext', 3], ['MediaTrackPrevious', 2]]) {
    await projector.evaluate(key => window.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true })), key)
    await expectRoom(number)
  }
  assert.equal(await projector.locator('#lightbox').isVisible(), false)
  assert.equal(await projectorUpdateCount(), messageCount, 'private paging did not need a room repair')

  // An older window can still write to shared storage. Simulate a missed event at the
  // presenter, and exercise all of the projector's storage recovery paths synchronously.
  await presenter.evaluate(() => { window.deferDeckStorageEvents = true })
  const { escapedSequence, restoredSlides } = await projector.evaluate(() => {
    const key = Object.keys(localStorage).find(name => name.endsWith(':browser:state'))
    const held = JSON.parse(localStorage.getItem(key))
    const escaped = { ...held, index: 2, beat: 2, seq: held.seq + 1, updatedAt: Date.now() }
    const stored = JSON.stringify(escaped)
    const activeSlide = () => document.querySelector('#stage > .slide.active')?.dataset.id
    localStorage.setItem(key, stored)
    window.recoverDeckState()
    const poll = activeSlide()
    window.dispatchEvent(new PageTransitionEvent('pageshow'))
    const show = activeSlide()
    document.dispatchEvent(new Event('visibilitychange'))
    const visible = activeSlide()
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: stored, storageArea: localStorage }))
    return { escapedSequence: escaped.seq, restoredSlides: [poll, show, visible, activeSlide()] }
  })
  assert.deepEqual(restoredSlides, ['slide-1', 'slide-1', 'slide-1', 'slide-1'],
    'the recovery poll, pageshow, visibility and storage events respect the room hold')
  await projector.waitForFunction(seq => {
    const key = Object.keys(localStorage).find(name => name.endsWith(':browser:state'))
    const held = JSON.parse(localStorage.getItem(key))
    return held.seq > seq && held.index === 0
  }, escapedSequence)
  await presenter.evaluate(() => { window.deferDeckStorageEvents = false })
  await projector.waitForFunction(() => document.querySelector('#stage > .slide.active')?.dataset.id === 'slide-1')
  await get('presenterLookCancel').click()
  await flushSlideProjection()
  assert.deepEqual(await Promise.all([presenter, projector, phone, venue].map(active)), ['slide-1', 'slide-1', 'slide-1', 'slide-1'])
  const repairedCount = await projectorUpdateCount()
  await get('presenterLookAhead').click()
  // Native Enter in a focussed text control keeps its own behaviour.
  await get('presenterLookWorkspace').evaluate(node => node.appendChild(document.createElement('textarea')).focus())
  await presenter.locator('#presenterLookWorkspace textarea').fill('Private text')
  await presenter.keyboard.press('Enter')
  assert.equal(await presenter.locator('#presenterLookWorkspace textarea').inputValue(), 'Private text\n')
  await presenter.locator('#presenterLookWorkspace textarea').evaluate(node => node.remove())
  await presenter.keyboard.press('PageDown')
  await get('presenterLookGrid').click()
  assert.equal(await get('presenterLookSlide').isVisible(), false, 'the grid replaces the large slide')
  const grid = get('presenterLookGridPane')
  await grid.locator('[data-look-slide="0"]').dblclick()
  assert.match(await get('presenterLookShow').innerText(), /Show slide 1/)
  const targetCard = grid.locator('[data-look-slide="1"]')
  await targetCard.focus()
  await presenter.keyboard.down('Enter')
  assert.equal(await targetCard.getAttribute('aria-pressed'), 'true', 'Enter selects the focused card first')
  await presenter.keyboard.down('Enter')
  assert.equal(await targetCard.isVisible(), true, 'holding Enter cannot show the newly selected card')
  await presenter.keyboard.up('Enter')
  assert.match(await get('presenterLookShow').innerText(), /Show slide 2/)
  assert.equal(await get('twClock').getAttribute('data-status'), 'running', 'the talk clock continues during browsing')
  await flushSlideProjection()
  assert.equal(currentProjection.slideId, 'slide-1')
  // The paired window plus both remote receivers still show the original slide.
  assert.deepEqual(await Promise.all([projector, phone, venue].map(active)), ['slide-1', 'slide-1', 'slide-1'])
  assert.equal(await projectorUpdateCount(), repairedCount)
  assert.equal(await phone.evaluate(() => window.receivedLive.filter(m => m.type === 'slide.state').length), 1)
  assert.equal(await venue.evaluate(() => window.receivedLive.filter(m => m.type === 'slide.state').length), 1)

  if (shots) {
    await mkdir(shots, { recursive: true })
    await waitForPictures('presenterLookAudience', 'presenterLookNextPicture')
    await presenter.screenshot({ path: join(shots, 'look-ahead-grid-1440.png') })
    await get('presenterLookGrid').click()
    for (const width of [1280, 1440, 1728]) {
      await presenter.setViewportSize({ width, height: 900 })
      await waitForPictures('presenterLookSlide', 'presenterLookAudience', 'presenterLookNextPicture')
      await presenter.screenshot({ path: join(shots, 'look-ahead-page-' + width + '.png') })
    }
    await get('presenterLookGrid').click()
  }
  await targetCard.focus()
  await presenter.keyboard.press('Enter')
  await flushSlideProjection()
  assert.equal(currentProjection.slideId, 'slide-2')
  assert.equal(currentProjection.quickPollId, poll.pollId)
  await projector.waitForFunction(() => document.querySelector('#stage > .slide.active')?.dataset.id === 'slide-2')
  assert.deepEqual(await Promise.all([phone, venue].map(active)), ['slide-2', 'slide-2'])
  assert.equal(await venue.locator('#audiencePollSurface').isVisible(), false, 'the venue shows the new slide')
  assert.equal(await projector.locator('#audienceQuickPollPopup').isVisible(), false, 'the paired projector shows the new slide')
  assert.equal(await phone.locator('#audiencePollSurface').isVisible(), true, 'the phone can still vote')
  await phone.locator('.poll-option').first().click()
  await phone.locator('.poll-submit').click()
  const vote = await phone.evaluate(id => window.sentLive.find(message => message.type === 'vote.submit' && message.pollId === id), poll.pollId)
  assert(vote, 'the phone submitted to the original poll')
  assert.equal(voteInPoll(live, 'phone-voter', vote.pollId, vote.choice).tallies[vote.choice], 1, 'the open poll accepted that vote')
  assert.equal(pollStateFor(live, live.polls[vote.pollId], 'audience').tallies, undefined, 'held results remain private')
  assert.deepEqual(await presenter.evaluate(() => window.liveControls.map(action => action.type)), ['poll.open'])
  if (shots) {
    await presenter.setViewportSize({ width: 1440, height: 900 })
    await waitForPictures('currentPreview', 'nextPreview')
    await presenter.screenshot({ path: join(shots, 'look-ahead-after-show-1440.png') })
  }

  await presenter.evaluate(() => {
    const key = 'talkweaver:presenter:notes'
    localStorage.setItem(key, JSON.stringify({ placement: 'camera-column', scroll: 'auto', wpm: 130 }))
    window.dispatchEvent(new StorageEvent('storage', { key }))
  })
  await get('presenterLookAhead').click()
  assert.match(await get('presenterLookNotesBody').innerText(), /West cove/)
  assert.equal(await get('presenterLookNotes').getAttribute('data-notes-auto'), null)
  if (shots) {
    await presenter.setViewportSize({ width: 1440, height: 900 })
    await waitForPictures('presenterLookSlide', 'presenterLookAudience', 'presenterLookNextPicture')
    await presenter.screenshot({ path: join(shots, 'look-ahead-camera-column-1440.png') })
  }
  await presenter.keyboard.press('Escape')
  assert.equal(await get('presenterNotes').getAttribute('data-notes-auto'), 'running')
  assert.equal(await get('presenterLookAhead').evaluate(button => document.activeElement === button), false)
  await presenter.keyboard.press('Enter')
  assert.equal(await active(presenter), 'slide-3', 'Enter resumes normal live navigation after cancel')
  await presenter.keyboard.press('ArrowLeft')
  await get('presenterLookAhead').click()
  await get('presenterLookCancel').click()
  await presenter.keyboard.press('Space')
  assert.equal(await active(presenter), 'slide-3', 'Space resumes normal live navigation after cancel')

  await get('presenterInstantButton').evaluate(button => button.click())
  await get('instantText').fill('A half-typed instant slide')
  await get('presenterLookAhead').click()
  assert.equal(await get('presenterInstantCompose').isVisible(), false)
  await presenter.keyboard.press('Escape')
  assert.equal(await get('presenterInstantCompose').isVisible(), true)
  assert.equal(await get('instantText').inputValue(), 'A half-typed instant slide')
  assert.deepEqual(await presenter.evaluate(() => window.liveControls.map(action => action.type)), ['poll.open'])
  await presenter.evaluate(() => window.setInstantSlide({ kind: 'text', text: 'An earlier instant slide', shownAt: Date.now() }))
  await get('presenterLookAhead').click()
  await presenter.keyboard.press('Home')
  await get('presenterLookShow').click()
  assert.equal(await get('presenterInstantCompose').isVisible(), true, 'Show clears the old instant slide and restores the separate draft')
  assert.equal(await get('instantText').inputValue(), 'A half-typed instant slide')
  assert.deepEqual(await presenter.evaluate(() => window.liveControls.map(action => action.type)), ['poll.open', 'instant.clear'])

  const rehearsal = await context.newPage()
  await rehearsal.goto(fixture + '/deck?presenter=1&session=rehearsal#slide-1')
  const rehearse = id => rehearsal.locator('#' + id)
  if (await rehearse('twResume').isVisible()) await rehearse('twResumeNo').click()
  await rehearse('presenterLookAhead').click()
  await rehearsal.keyboard.press('End')
  await rehearse('presenterLookShow').click()
  assert.equal(await active(rehearsal), 'slide-3')
  assert.equal(await rehearse('presenterLookWorkspace').isVisible(), false, 'rehearsing exits Look ahead')
  assert.equal(await rehearsal.evaluate(() => Object.keys(localStorage).some(key => key.endsWith(':rehearsal:state:look-ahead'))), false)
  await rehearsal.keyboard.press('ArrowLeft')
  assert.equal(await active(rehearsal), 'slide-2', 'Previous works normally after rehearsal')
  const normalPayload = await rehearsal.evaluate(() => ({
    hash: location.hash, id: document.querySelector('#stage > .slide.active').dataset.id,
    dataset: { ...document.documentElement.dataset },
  }))
  assert.equal(presenterLiveSlideState(normalPayload.hash, { dataset: { id: normalPayload.id } }, normalPayload.dataset).slideId, 'slide-2')
  const lateProjector = await context.newPage()
  await lateProjector.goto(fixture + '/deck?audience=1&session=rehearsal#slide-1')
  assert.equal(await active(lateProjector), 'slide-2', 'a projector joining afterwards follows the current slide')
  await rehearsal.keyboard.press('ArrowRight')
  await lateProjector.waitForFunction(() => document.querySelector('#stage > .slide.active')?.dataset.id === 'slide-3')

  const orphan = await context.newPage()
  await orphan.goto(fixture + '/deck?audience=1&session=orphan#slide-1')
  const holdKey = await orphan.evaluate(() => {
    const deck = document.body.dataset.deckId || location.pathname
    const key = 'html-presentations:' + deck + ':orphan:state:look-ahead'
    localStorage.setItem(key, String(Date.now()))
    return key
  })
  await orphan.keyboard.press('PageDown')
  assert.equal(await active(orphan), 'slide-1', 'a fresh presenter heartbeat keeps the projector held')
  await orphan.evaluate(key => localStorage.setItem(key, String(Date.now() - 60_000)), holdKey)
  await orphan.keyboard.press('PageDown')
  assert.equal(await active(orphan), 'slide-2', 'a projector ignores a hold with an expired presenter heartbeat')
  await orphan.evaluate(key => localStorage.setItem(key, String(Date.now())), holdKey)
  const replacementPresenter = await context.newPage()
  await replacementPresenter.goto(fixture + '/deck?presenter=1&session=orphan#slide-2')
  assert.equal(await orphan.evaluate(key => localStorage.getItem(key), holdKey), null, 'presenter startup clears an abandoned hold')
  assert.deepEqual(errors, [])
  console.log('Presenter, paired projector, live phone and venue stayed on slide 1 through browsing. Show moved all three audiences, and phones retained voting.')
} finally {
  await browser.close()
}
