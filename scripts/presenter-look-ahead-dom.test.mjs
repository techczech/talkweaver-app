import assert from 'node:assert/strict'
import { JSDOM, VirtualConsole } from 'jsdom'
import { buildDeckHtmlFromModel } from '../compiler/scripts/lib/07-assembly.mjs'
import { createPresenterSlideReporter, presenterLiveSlideState } from '../src/preload/present-live-state.ts'

const markup = await buildDeckHtmlFromModel({
  title: 'Rocky shore',
  meta: { handout_url: 'https://tides.example.invalid' },
  slides: [
    { id: 'wall', title: 'Harbour wall', blocks: [{ type: 'paragraph', text: 'Meet on the steps.' }] },
    { id: 'route', title: 'Route', mode: 'reveal', blocks: [{ type: 'paragraph', text: 'Follow the dry ridge.' }] },
    { id: 'cove', title: 'West cove', blocks: [{
      type: 'image', alt: 'Landing place', caption: 'The landing place at the cove',
      src: 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2220%22 height=%2220%22/%3E',
    }] },
  ],
})

const errors = []
const channels = new Map()
const updates = []
let setStatus
let setInstant
const liveActions = []
function deck(role) {
  const console = new VirtualConsole()
  console.on('jsdomError', error => errors.push(error.message))
  return new JSDOM(markup, {
    url: `https://tides.example.invalid/?${role}=1&session=look-ahead-test#wall`,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: console,
    beforeParse(window) {
      window.ResizeObserver = class { observe() {} disconnect() {} }
      window.BroadcastChannel = class {
        constructor(key) {
          this.key = key
          const peers = channels.get(key) ?? new Set()
          peers.add(this)
          channels.set(key, peers)
          window.addEventListener('pagehide', () => peers.delete(this))
        }
        addEventListener(type, receive) { if (type === 'message') this.receive = receive }
        postMessage(message) {
          if (role === 'presenter') updates.push(message)
          for (const peer of channels.get(this.key)) {
            if (peer !== this) queueMicrotask(() => peer.receive?.({ data: message }))
          }
        }
      }
      if (role === 'presenter') window.twLivePollBridge = {
        onStatus(callback) { setStatus = callback },
        onState() {}, onOperation() {}, onJoin() {},
        onInstant(callback) { setInstant = callback },
        action: async action => {
          liveActions.push(action)
          if (action.type === 'instant.clear') setInstant(null)
          return { success: true, status: 'pending' }
        },
      }
    },
  })
}

const presenter = deck('presenter')
const audience = deck('audience')
const p = presenter.window
const a = audience.window
const byId = id => p.document.getElementById(id)
const key = (value, extra = {}, target = p.document.body) =>
  target.dispatchEvent(new p.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...extra }))
const settle = () => new Promise(resolve => setImmediate(resolve))
const active = window => window.document.querySelector('.slide.active')?.dataset.id
const progress = () => {
  const name = Object.keys(p.sessionStorage).find(key => key.endsWith(':progress'))
  return JSON.parse(p.sessionStorage.getItem(name))
}
// Video ownership has a heartbeat even when there are no new slide messages.
const projectorUpdates = () => updates.filter(message => message.state || (message.command !== 'look-room-lock' && !(message.command === 'video-playback' && message.heartbeat)))
const projection = () => presenterLiveSlideState(p.location.hash, p.document.querySelector('.slide.active'), p.document.documentElement.dataset)
const published = []
const { report: observe } = createPresenterSlideReporter(projection, value => published.push(value))
const observer = new p.MutationObserver(observe)
observer.observe(p.document.documentElement, { attributes: true, attributeFilter: ['data-tw-live-reveal', 'data-tw-live-focus', 'data-tw-live-lightbox', 'data-tw-live-talk-qr', 'data-tw-live-quick-poll-id'] })
p.addEventListener('hashchange', observe)
p.addEventListener('tw-look-ahead-show', observe)

try {
  await settle()
  assert.deepEqual(errors, [])
  setStatus?.('live')
  observe()
  const initial = projection()
  updates.length = 0
  const toggle = byId('presenterLookAhead')
  assert.ok(toggle, 'Look ahead is available beside Outline in the compiled presenter')
  const initialProgress = progress()
  toggle.click()
  assert.equal(byId('presenterLookGrid').dataset.tip, 'Open private slide grid')
  assert.equal(byId('presenterLookPrevious').dataset.tip, 'Look back one slide')
  assert.equal(byId('presenterLookNext').dataset.tip, 'Look on one slide')
  for (const input of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'PageDown', 'PageUp',
    'MediaTrackPrevious', 'MediaTrackNext', 'Backspace', ' ', 'Home', 'End', '1', 'b', 's',
    'u', 'q', 'i', 'h', 'd', 'z', 'm', 'F5']) {
    key(input)
    await settle()
    assert.equal(published.length, 1, input + ' sent no live slide update')
  }
  for (const id of ['presenterPrev', 'presenterNext', 'skipNextBtn', 'presenterFirst', 'presenterLast',
    'returnBtn', 'outlineBtn', 'liveTalkQr', 'presenterInstantBack', 'presenterQuickPollDismiss']) byId(id).click()
  p.location.hash = '#cove'
  p.dispatchEvent(new p.HashChangeEvent('hashchange'))
  byId('presenterLookGrid').click()
  assert.equal(byId('presenterLookGrid').dataset.tip, 'Look at one slide at a time')
  const card = byId('presenterLookGridPane').querySelector('[data-look-slide="1"]')
  card.click()
  card.dispatchEvent(new p.MouseEvent('dblclick', { bubbles: true }))
  key(' ', { code: 'Space' }, byId('presenterLookShow'))
  await settle()
  assert.equal(active(p), 'wall')
  assert.equal(active(a), 'wall')
  assert.equal(p.location.hash, '#wall')
  assert.deepEqual(progress(), initialProgress, 'private slides were never marked shown')
  assert.deepEqual(projection(), initial)
  assert.deepEqual(liveActions, [], 'private input did not send any live controls')
  assert.equal(published.length, 1, 'no live slide update for phones or venue')
  assert.deepEqual(projectorUpdates(), [], 'no new messages to the projector')
  assert.match(byId('presenterLookShow').textContent, /Show slide 2/)
  assert.equal(byId('presenterLookShow').dataset.tip, 'Show slide 2 to the audience')
  assert.equal(byId('presenterLookCancel').dataset.tip, 'Go back to slide 1, change nothing')

  key('Enter')
  key('Enter', { repeat: true })
  p.dispatchEvent(new p.KeyboardEvent('keyup', { key: 'Enter' }))
  await settle()
  assert.equal(active(p), 'route')
  assert.equal(active(a), 'route')
  assert.equal(published.length, 2, 'explicit Show produces one new live slide state')
  assert.equal(published[1].slideId, 'route')
  assert.deepEqual(published[1].focus, { kind: 'reveal', step: 0 }, 'the shown slide starts at its first reveal')
  assert.deepEqual(progress().shown, [0, 1], 'the shown slide was added to the run')
  assert.equal(updates.filter(message => message.state?.index === 1).length, 1, 'one new projector slide state')

  updates.length = 0
  toggle.click()
  key('ArrowRight')
  key('Escape')
  await settle()
  assert.equal(active(a), 'route')
  assert.equal(published.length, 2)
  assert.deepEqual(projectorUpdates(), [])

  // The shortcut and the command panel both open the same private view.
  key('O', { shiftKey: true })
  assert.equal(byId('presenterLookShow').hidden, false)
  byId('presenterLookCancel').click()
  key('P', { ctrlKey: true, shiftKey: true })
  byId('presenterCommandResults').querySelector('[data-palette-id="look-ahead"]').click()
  assert.equal(byId('presenterLookShow').hidden, false)
  byId('presenterLookCancel').click()

  key('u')
  await settle()
  assert.ok(a.document.querySelector('.talk-qr'))
  key('O', { shiftKey: true })
  assert.ok(byId('presenterLookAudience').querySelector('svg'), 'the room tile shows the live QR')
  key('ArrowRight')
  key('Escape')
  await settle()
  assert.ok(a.document.querySelector('.talk-qr'), 'cancel kept the room QR')
  key('O', { shiftKey: true })
  key('ArrowRight')
  byId('presenterLookShow').click()
  await settle()
  assert.equal(active(a), 'cove')
  assert.equal(a.document.querySelector('.talk-qr'), null)

  key('z')
  await settle()
  assert.equal(a.document.getElementById('lightboxImg').alt, 'Landing place')
  toggle.click()
  assert.equal(byId('presenterLookAudience').querySelector('img').alt, 'Landing place')
  key('Escape')
  assert.equal(a.document.getElementById('lightboxImg').alt, 'Landing place', 'cancel kept the exact crop')
  toggle.click()
  byId('presenterLookShow').click()
  await settle()
  assert.equal(a.document.getElementById('lightbox').hidden, true, 'explicit Show restores the normal slide even on a same-slide jump')

  setInstant({ kind: 'text', text: 'Meet at the steps', shownAt: Date.now() })
  await settle()
  assert.match(a.document.querySelector('.instant-slide-surface:not([hidden])').textContent, /Meet at the steps/)
  toggle.click()
  assert.match(byId('presenterLookAudience').textContent, /Meet at the steps/)
  key('ArrowLeft')
  assert.deepEqual(liveActions, [], 'private paging did not clear the instant slide')
  byId('presenterLookShow').click()
  await settle()
  assert.deepEqual(liveActions.map(action => action.type), ['instant.clear'])
  assert.equal(active(a), 'route')
  assert.equal(a.document.querySelector('.instant-slide-surface:not([hidden])'), null)

  // Rehearsal has no live session and no paired projector. A destination arriving after a
  // mouse press invalidates that press even if its click lands on the same physical button.
  a.dispatchEvent(new a.PageTransitionEvent('pagehide'))
  setStatus('ended')
  await settle()
  toggle.click()
  key('ArrowLeft')
  const show = byId('presenterLookShow')
  assert.match(show.textContent, /Rehearse from slide 1/)
  assert.equal(show.dataset.tip, 'Rehearse from slide 1')
  show.dispatchEvent(new p.MouseEvent('pointerdown', { bubbles: true, detail: 1 }))
  setStatus('live')
  show.dispatchEvent(new p.MouseEvent('click', { bubbles: true, detail: 1 }))
  await settle()
  assert.match(show.textContent, /Show slide 1 to the audience/)
  assert.equal(show.dataset.tip, 'Show slide 1 to the audience')
  assert.equal(active(p), 'route', 'an activation begun in rehearsal did not publish')
  show.click()
  await settle()
  assert.equal(active(p), 'wall')
  assert.deepEqual(errors, [])
  console.log('Presenter Look ahead preserves the projector and live slide state until an explicit Show')
} finally {
  observer.disconnect()
  presenter.window.close()
  audience.window.close()
}
