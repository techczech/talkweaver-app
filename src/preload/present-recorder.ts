import { createPresenterVideo } from './presenter-video-capture'
import type { CaptureChoice } from '../shared/recording-devices'
/// <reference lib="dom" />
// Recording bridge — a preload TalkWeaver attaches to the PRESENT window only when it
// opens it (opt-in). A deck opened as a plain portable file has no preload, so it has no
// REC control and stays fully portable (spec, ADR-0035). Running here, the bridge:
//   • records the presenter's mic (present-audio-capture.ts: MediaRecorder, loss detection and
//     reacquiring the input, chunks streamed to disk through main as they arrive), always exactly
//     the microphone chosen in the Microphone menu (shared/microphone-choice.ts; 9 Nov incident),
//   • builds the slide-time index by watching which slide id is in the URL hash,
//   • hands the audio + raw marks + session metadata to main on stop (recording:save).
//
// It shares the DOM with the deck runtime but lives in its own isolated JS world
// (contextIsolation), so it never touches the presenter template's code — it ADDS the REC
// cluster and its toasts (present-rec-ui.ts, mounted in the status bar's recording slot) and
// reads the hash the runtime already maintains. Nothing here removes
// or moves an existing control, and no path can lose a saved recording: audio is written to
// local disk as it is recorded, before any upload (main, recording-stream.ts).
//
// SLIDE CAPTURE — why polling, not `hashchange`: the runtime updates the slide hash via
// `history.replaceState` (template line ~5578), and replaceState/pushState DO NOT fire a
// `hashchange` event — that event only fires on real navigation. So a `hashchange`
// listener would miss every presenter-driven slide advance (arrow keys, Next). We instead
// poll `location.hash` (shared across isolated worlds) on a light interval and emit an
// `enter` mark when it changes, with a `hashchange` listener kept as belt-and-braces for
// any externally-driven change (audience sync, manual URL edit).

import { ipcRenderer } from 'electron'
import type { InkStroke } from '../../worker/protocol'
import { recordedDeckInk } from './recorder-ink'
import { mountEditBridge } from './present-edit-bridge'
import { mountLiveBridge } from './present-live-bridge'
import { mountPresentPageActivity } from './present-page-activity'
import type { PresentationCloseOffer, LiveCloseAction } from './present-close-flow'
import { shouldOfferRecordingStart } from './present-recording-offer'
import { mountRecUi } from './present-rec-ui'
import type { RunKind } from './present-rec-view'
import { createAudioCapture, type AudioCapture, type AudioEvent, type AudioStatus, type CapturedAudio } from './present-audio-capture'
import { audioInputs, createNewInputWatch, exactInputConstraints, findSameInput, inputForRecording, inputName, isPseudoInput, needsPermission, type AudioInput } from '../shared/microphone-choice.ts'

// ── Types ────────────────────────────────────────────────────────────────────

// idle → recording ⇄ paused → (confirm if short) → saving → saved   (error is terminal-for-this-run).
// `confirm` = a short recording is waiting on a Keep/Discard choice — nothing is saved until then.
export type RecState = 'idle' | 'recording' | 'paused' | 'confirm' | 'saving' | 'saved' | 'error'

// A raw mark is stamped on the RAW recorder clock (ms since record start, paused time
// INCLUDED). The pure ledger module (16-presentation-ledger.mjs, in main) re-bases these
// onto the pause-aware recording clock — the bridge does no pause math for the marks.
// enter = slide change · reveal = an in-slide build step (fragments shown/hidden) ·
// highlight = a live highlight added/cleared — so replay can reproduce what was on screen.
// ink = the Pen's strokes on the layer being shown changed (ticket 08): only while recording, into
// the recording file only (owner, 9 Oct 2026). The slide's own layer, or a zoomed image's (`space:
// 'image'` and the image's index, in the image's own 0–1 units, as the projector and venue use).
type RawEvent = 'enter' | 'reveal' | 'highlight' | 'ink' | 'clip' | 'pause' | 'resume' | 'stop' | 'flag' | 'refresh' | 'refreshed'
type HighlightRange = { block: number; start: number; end: number }
export interface RawMark {
  event: RawEvent
  slideId?: string
  tMs: number
  hidden?: number // reveal: fragments still hidden on the slide (fewer = more revealed)
  marks?: number // highlight: count of live highlight marks on the slide
  ranges?: HighlightRange[] // highlight: reconstructed text ranges; omitted if reconstruction fails
  ink?: InkStroke[] // ink: the layer's strokes after the change (checked by recorder-ink.ts, caps and bytes)
  space?: 'image' // ink: a zoomed image's layer (absent: the slide's own)
  image?: number // ink: which image of the slide (its zoom index)
  clip?: { src: string; atS: number } // clip: a slide video started playing: the clip as authored in the talk, and its position (s)
}

export interface RecContext {
  layered?: boolean
  captureChoice?: CaptureChoice
  talkSlug: string
  talkTitle: string
  timerTargetMin: number
  pathwayId: string | null
  preferredPlannedRunId: string | null
  // Below this pause-aware length, stopping asks Keep/Discard instead of saving straight away
  // (a short recording is never silently dropped). Settings → Recording; default 20s.
  discardThresholdMs: number
  // Main sets this from an env flag for the e2e harness — synthesise audio instead of
  // opening a real mic, so the capture path is exercised headlessly. Never set in production.
  testMode: boolean
  // How long reopening a microphone may take (default 8 s). Main never sends it; tests shorten it.
  streamTimeoutMs?: number
  // The microphone chosen on this Mac, by name (Settings › Recording › Microphone). Empty: the
  // Mac's built-in microphone.
  microphone: string
}

export interface SaveResult {
  captureUnknown?: boolean
  capture?: import('../main/recording-layers').LayerManifest | null
  ok: boolean
  sessionId?: string
  kind?: RunKind
  discarded?: boolean
  error?: string
  /** Set when the Run was kept beside its audio in TalkWeaver's own folder (the talk's vault is not open). */
  kept?: 'app-data'
  /** What main says to the presenter about this save, in one sentence. */
  message?: string
}

type PlannedRunChoice = {
  id: string
  plannedDate?: string
  eventTitle?: string
  audience?: string
  slideSet?: { kind: 'full' } | { kind: 'pathway'; pathwayId: string }
  preferred?: boolean
}

export interface RecorderController {
  getState(): RecState
  /** Pause-aware recording length in ms (frozen while paused; final after stop). */
  displayMs(): number
  /** The slide id currently in the URL hash (the ledger `{id=…}`). */
  currentSlideId(): string
  captureChoice(): CaptureChoice
  chooseCapture(choice: CaptureChoice): void
  checkedCamera(name: string, deviceId?: string): void
  videoStatus(): { cameraLost: boolean; diskError: boolean }
  refreshResumed(): boolean
  cameraStream(): MediaStream | null
  discardTake(): Promise<void>
  markMistake(): void
  start(): Promise<void>
  pause(): void
  resume(): void
  /** Stop recording; forceKeep explicitly keeps short clips, otherwise they await confirmSave. */
  stop(forceKeep?: boolean): Promise<SaveResult | null>
  /** Resolve a short recording or retry a failed audio save; keep=false explicitly discards pending audio. */
  confirmSave(keep: boolean): Promise<SaveResult | null>
  /** Fired on every state transition and whenever the current slide changes. */
  onChange(cb: (state: RecState) => void): void
  /** Fired when the presenter moves to another slide WHILE paused (drives the resume offer). */
  onSlideMovedWhilePaused(cb: () => void): void
  /** Fired with a human-readable message when recording fails (mic denied, save error). */
  onError(cb: (message: string) => void): void
  /** Last save result (for the injected UI to reflect "saved" vs "discarded"). */
  talkSlug(): string
  lastSave(): SaveResult | null
  /** Persist the always-on wall-clock Run, or change the kind of an already-saved Run. */
  saveRun(kind: RunKind, plannedRunId?: string): Promise<SaveResult | null>
  plannedRuns(): Promise<PlannedRunChoice[]>
  setKind(kind: RunKind): Promise<SaveResult | null>
  finaliseRun(): Promise<void>
  currentKind(): RunKind
  runGate(): { gatePassed: boolean; lastSlideReached: boolean; wallMs: number; forwardAdvances: number; saved: boolean; audioArmed: boolean }
  onRunOffer(cb: () => void): void
  /** Fired at most once per session: the talk left a long-held title slide with no recording running. */
  onRecordingStartOffer(cb: () => void): void
  onCloseOffer(cb: (offer: PresentationCloseOffer) => void): void
  closeWindow(liveAction?: LiveCloseAction): Promise<void>
  /** Whether audio is still arriving while recording (lost, reconnecting, gaps so far). */
  audioStatus(): AudioStatus
  /** Open the chosen input again after the audio was lost ("Resume recording" on the notice). */
  reacquireAudio(): Promise<boolean>
  /** The Mac's audio inputs and the one recordings use (before recording: refreshed from the remembered choice). */
  microphones(): Promise<{ inputs: AudioInput[]; chosen: AudioInput | null }>
  /** Use this input from now on, remembered on this Mac; while recording, a new segment begins on it. */
  chooseMicrophone(input: AudioInput): Promise<boolean>
  /** A stream of this input for the level meter; the caller stops its tracks. */
  previewMicrophone(input: AudioInput): Promise<MediaStream>
  /** The name of the input recordings use, or ''. */
  microphoneName(): string
  /** Fired once per session for each input connected while the presenter is open. */
  onNewMicrophone(cb: (input: AudioInput) => void): void
  /** Fired when Record cannot tell which input to use (no chosen or built-in one): the presenter picks. */
  /** Record found no microphone it may use; `missing` names the chosen one when it is not connected. */
  onNeedMicrophone(cb: (missing: string) => void): void
  /** A failed save: write the held audio (and any of it already on disk) to a folder the presenter picks. */
  exportHeldAudio(): Promise<boolean>
  /** Fired when audio is lost, being reconnected, restored, or a reconnect fails. */
  onAudio(cb: (status: AudioStatus, event: AudioEvent, detail?: { gapMs?: number }) => void): void
}

// ── Context from main ────────────────────────────────────────────────────────

async function loadContext(): Promise<RecContext> {
  try {
    const c = await ipcRenderer.invoke('recording:context')
    return {
      talkSlug: c?.talkSlug ?? 'talk',
      talkTitle: c?.talkTitle ?? c?.talkSlug ?? 'talk',
      timerTargetMin: typeof c?.timerTargetMin === 'number' ? c.timerTargetMin : 0,
      pathwayId: typeof c?.pathwayId === 'string' ? c.pathwayId : null,
      preferredPlannedRunId: typeof c?.preferredPlannedRunId === 'string' ? c.preferredPlannedRunId : null,
      discardThresholdMs: typeof c?.discardThresholdMs === 'number' ? c.discardThresholdMs : 20000,
      testMode: !!c?.testMode,
      layered: c?.layered === true,
      captureChoice: c?.captureChoice === 'camera' ? 'camera' : 'voice',
      microphone: typeof c?.microphone === 'string' ? c.microphone : '',
      ...(typeof c?.streamTimeoutMs === 'number' && c.streamTimeoutMs > 0 ? { streamTimeoutMs: c.streamTimeoutMs } : {})
    }
  } catch {
    // Handler not registered (older main / non-recording present) — degrade to inert defaults.
    return { talkSlug: 'talk', talkTitle: 'talk', timerTargetMin: 0, pathwayId: null, preferredPlannedRunId: null, discardThresholdMs: 20000, testMode: false, microphone: '' }
  }
}

// ── Audio stream ─────────────────────────────────────────────────────────────

function hashSlideId(): string {
  return location.hash.startsWith('#') ? decodeURIComponent(location.hash.slice(1)) : ''
}

function normaliseKind(value: unknown): RunKind {
  return value === 'rehearsal' || value === 'recording' ? value : 'delivery'
}

// A deterministic, mic-free stream for the e2e harness: a 440Hz tone routed into a
// MediaStream. Produces a real, non-empty webm so the whole capture→save→upload path is
// tested without hardware or an OS permission prompt.
function syntheticStream(): MediaStream {
  const Ctor: typeof AudioContext =
    (window as unknown as { AudioContext: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
      .AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
  const ac = new Ctor()
  void ac.resume?.() // ensure the context runs so the tone actually produces samples (headless)
  const osc = ac.createOscillator()
  const dest = ac.createMediaStreamDestination()
  osc.frequency.value = 440
  osc.connect(dest)
  osc.start()
  const stream = dest.stream
  for (const track of stream.getTracks()) {
    const stop = track.stop.bind(track)
    track.stop = () => { stop(); try { osc.stop() } catch { /* stopped */ } void ac.close() }
  }
  return stream
}

// What a clip mark names: the authored reference when the deck has one (the local file as written in
// the talk), else the video's own address with any query string and fragment cut off, so a signed
// URL's token never reaches a Run file. An inlined video's data: URI is never stored.
export function clipSource(ref: unknown, src: unknown): string {
  const authored = typeof ref === 'string' && ref ? ref : ''
  const text = authored || (typeof src === 'string' ? src : '')
  if (/^data:/i.test(text)) return ''
  const isUrl = /^https?:\/\//i.test(text)
  const kept = authored && !isUrl ? text : text.replace(/[?#][\s\S]*$/, '')
  return kept.slice(0, 2000)
}

// ── Controller ───────────────────────────────────────────────────────────────

export function createRecorderController(ctx: RecContext): RecorderController {
  let state: RecState = 'idle'
  let captureChoice: CaptureChoice = ctx.captureChoice ?? 'voice'
  let refreshedUntil = 0
  let cameraName = ''
  let cameraDeviceId = ''
  const video = createPresenterVideo(() => displayMs(), () => emitChange(), ctx.testMode)
  const rawMarks: RawMark[] = []
  let startedAtIso = ''
  // The microphone, MediaRecorder, loss detection and the stream to disk (present-audio-capture.ts).
  const audioCbs: Array<(s: AudioStatus, e: AudioEvent, d?: { gapMs?: number }) => void> = []
  const capture: AudioCapture = createAudioCapture({
    invoke: (channel, payload) => ipcRenderer.invoke(channel, payload),
    getStream: () => getStream(),
    inputReturned: (devices) => ctx.testMode || findSameInput(audioInputs(devices), mic) !== null,
    // The one place an input becomes the one in use: a stream the capture accepted.
    accepted: (stream) => { const input = streamInputs.get(stream); if (input) mic = input },
    streamTimeoutMs: ctx.streamTimeoutMs,
    clock: () => displayMs()
  })
  capture.onStatus((s, e, d) => {
    for (const cb of audioCbs) cb(s, e, d)
    emitChange()
  })

  // Timing on the raw clock (performance.now). Marks use rawNow(); the visible clock is
  // pause-aware and freezes while paused (pauseStartRaw), so it matches the audio length.
  let t0 = 0
  let pausedAccum = 0
  let pauseStartRaw: number | null = null
  let frozenDisplayMs: number | null = null

  let lastHash = hashSlideId()
  let lastReveal = 0 // fragments hidden on the current slide (reveal build state)
  let lastHl = 0 // live highlight marks on the current slide
  let lastInk = '' // `${slideId}|${space}|${image}|${strokes}` of the Pen's ink last recorded
  let saveResult: SaveResult | null = null
  let stopping = false
  let pendingAudio: CapturedAudio | null = null // a stopped recording awaiting save (or a Keep/Discard choice)
  let savedRunSessionId: string | null = null
  let savedRunKind: RunKind = 'delivery'
  let savedRunCanFinalise = false
  let toastDismissed = false
  let finaliseTimer: number | null = null

  // Always-on Run capture. This is wall-clock and local-only until L / save-offer commits it.
  const runMarks: RawMark[] = []
  let runStartedAtIso = new Date().toISOString()
  let runT0 = performance.now()
  let runLastHash = hashSlideId()
  let runLastSlideIndex = -1
  let runForwardAdvances = 0
  let runLastSlideReached = false
  let runLastReveal = 0
  let runLastHl = 0

  // The start-recording offer (present-recording-offer.ts): which slide index is showing, and
  // when the presenter arrived on the title slide (null while elsewhere).
  let offerSlideIndex = -1
  let titleArrivedAt: number | null = null
  let startOffered = false

  const changeCbs: Array<(s: RecState) => void> = []
  const pausedMoveCbs: Array<() => void> = []
  const errorCbs: Array<(m: string) => void> = []
  const runOfferCbs: Array<() => void> = []
  const startOfferCbs: Array<() => void> = []
  const closeOfferCbs: Array<(offer: PresentationCloseOffer) => void> = []

  const emitChange = (): void => { for (const cb of changeCbs) cb(state) }
  const emitPausedMove = (): void => { for (const cb of pausedMoveCbs) cb() }
  const emitError = (m: string): void => { for (const cb of errorCbs) cb(m) }
  const emitRunOffer = (): void => { for (const cb of runOfferCbs) cb() }
  const emitStartOffer = (): void => { for (const cb of startOfferCbs) cb() }
  const emitCloseOffer = (offer: PresentationCloseOffer): void => { for (const cb of closeOfferCbs) cb(offer) }

  const rawNow = (): number => (t0 ? performance.now() - t0 : 0)
  const runNow = (): number => Math.max(0, performance.now() - runT0)

  function displayMs(): number {
    if (frozenDisplayMs !== null) return frozenDisplayMs
    if (state === 'idle') return 0
    const openPause = pauseStartRaw !== null ? rawNow() - pauseStartRaw : 0
    return Math.max(0, rawNow() - pausedAccum - openPause)
  }

  const activeSlide = (): Element | null => document.querySelector('.slide.active')
  const allSlides = (): Element[] => Array.from(document.querySelectorAll('.slide'))
  const hiddenCount = (el: Element | null): number => (el ? el.querySelectorAll('.hidden-fragment').length : 0)
  const markCount = (el: Element | null): number => (el ? el.querySelectorAll('mark.hl-mark').length : 0)
  const HIGHLIGHT_BLOCK_SELECTOR = 'h1,h2,h3,h4,p,li,blockquote,figcaption,.statement,.fl-text,.card-comment,th,td,.tl-text,.smartart-node > .smartart-label'
  const activeSlideIndex = (): number => {
    const active = activeSlide()
    if (!active) return -1
    return allSlides().indexOf(active)
  }
  const isAudioArmed = (): boolean => stopping || state === 'recording' || state === 'paused' || state === 'confirm' || ((state === 'saving' || state === 'error') && !!pendingAudio)
  const gatePassed = (): boolean => runLastSlideReached || (runNow() >= 5 * 60_000 && runForwardAdvances >= 5)

  function highlightableBlocks(slide: Element | null): Element[] {
    if (!slide) return []
    return Array.from(slide.querySelectorAll(HIGHLIGHT_BLOCK_SELECTOR))
      .filter((el) => !el.closest('aside.notes'))
  }

  function blockTextNodes(block: Element): Text[] {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null)
    const nodes: Text[] = []
    let node: Node | null
    while ((node = walker.nextNode())) nodes.push(node as Text)
    return nodes
  }

  function charOffsetOf(block: Element, node: Node, offset: number): number {
    let acc = 0
    const nodes = blockTextNodes(block)
    for (const tn of nodes) {
      if (tn === node) return acc + offset
      acc += tn.nodeValue?.length ?? 0
    }
    const pre = document.createRange()
    pre.selectNodeContents(block)
    try { pre.setEnd(node, offset) } catch { return acc }
    return pre.toString().length
  }

  function serializeHighlightMark(slide: Element, mark: Element): HighlightRange | null {
    const blocks = highlightableBlocks(slide)
    const block = mark.closest(HIGHLIGHT_BLOCK_SELECTOR)
    if (!block) return null
    const blockIndex = blocks.indexOf(block)
    if (blockIndex < 0) return null
    const markedTextNodes = blockTextNodes(mark)
    if (markedTextNodes.length === 0) return null
    const first = markedTextNodes[0]
    const last = markedTextNodes[markedTextNodes.length - 1]
    let start = charOffsetOf(block, first, 0)
    let end = charOffsetOf(block, last, last.nodeValue?.length ?? 0)
    if (end < start) [start, end] = [end, start]
    if (end <= start) return null
    return { block: blockIndex, start, end }
  }

  function currentHighlightRanges(slide: Element | null): HighlightRange[] | undefined {
    try {
      if (!slide) return undefined
      const marks = Array.from(slide.querySelectorAll('mark.hl-mark'))
      const ranges: HighlightRange[] = []
      for (const mark of marks) {
        const range = serializeHighlightMark(slide, mark)
        if (!range) return undefined
        ranges.push(range)
      }
      return ranges
    } catch {
      return undefined
    }
  }

  function highlightMark(slideId: string, marks: number, tMs: number, ranges: HighlightRange[] | undefined): RawMark {
    const mark: RawMark = { event: 'highlight', slideId, marks, tMs }
    if (ranges) mark.ranges = ranges
    return mark
  }

  // The Pen's committed strokes on the layer shown (the slide's, or a zoomed image's), from the slot
  // the deck writes for the venue screen (data-tw-live-ink). A change is a mark, and so is a change
  // of layer on the same slide (zoom in or out), so replay shows the layer the audience saw. While a
  // stroke is being drawn (a draft, and a long line's pieces with it) nothing is recorded.
  function noteInk(slideId: string, tMs: number): void {
    // Nothing while the deck is frozen on a live page picture (its marks are never recorded).
    const read = recordedDeckInk(document.documentElement, slideId)
    if (!read) return
    const { strokes, layer } = read
    const signature = `${slideId}|${layer.space ?? 'slide'}|${layer.image ?? ''}|${JSON.stringify(strokes)}`
    if (signature === lastInk) return
    const sameSlide = lastInk.startsWith(`${slideId}|`)
    lastInk = signature
    if (strokes.length || sameSlide) rawMarks.push({ event: 'ink', slideId, tMs, ...layer, ink: strokes })
  }

  // A slide video started playing. It plays in the audience window, which reports it to this
  // presenter deck over the peer channel; the deck finds the video in its own copy and publishes
  // `{ seq, slideId, ref, src, atS }` on the root's data-tw-clip-play with a plain tw-clip-play
  // event (this preload is a separate JS world, the DOM is the bridge, as with data-tw-live-ink).
  // Logged only while recording: a paused or stopped recorder logs nothing. A resume after a pause
  // also starts playing, so it is logged too (it gives the position).
  // `seq` is the play's own id; the recent ones are kept so a repeat of any of them is dropped.
  const recentClipSeqs = new Set<string>()
  function noteClipPlay(): void {
    const raw = document.documentElement.dataset.twClipPlay
    if (!raw) return
    let play: { seq?: unknown; slideId?: unknown; ref?: unknown; src?: unknown; atS?: unknown }
    try { play = JSON.parse(raw) } catch { return }
    if (typeof play.seq !== 'string' || !play.seq || recentClipSeqs.has(play.seq)) return
    recentClipSeqs.add(play.seq)
    if (recentClipSeqs.size > 64) recentClipSeqs.delete(recentClipSeqs.values().next().value as string)
    if (state !== 'recording') return
    if (typeof play.slideId !== 'string' || !play.slideId) return
    if (typeof play.atS !== 'number' || !Number.isFinite(play.atS) || play.atS < 0 || play.atS > 86400) return
    const atS = play.atS
    rawMarks.push({ event: 'clip', slideId: play.slideId, tMs: rawNow(), clip: { src: clipSource(play.ref, play.src), atS } })
  }
  document.addEventListener('tw-clip-play', noteClipPlay)

  function pushRunState(): void {
    void ipcRenderer.invoke('recording:run-state', {
      talkSlug: ctx.talkSlug,
      sessionId: savedRunSessionId ?? undefined,
      saved: !!savedRunSessionId,
      gatePassed: gatePassed(),
      audioArmed: isAudioArmed(),
      lastSlideReached: runLastSlideReached,
      wallMs: runNow(),
      forwardAdvances: runForwardAdvances
    }).catch(() => {})
  }

  function scheduleFinalise(): void {
    if (!savedRunSessionId || !savedRunCanFinalise || isAudioArmed()) return
    if (finaliseTimer !== null) window.clearTimeout(finaliseTimer)
    finaliseTimer = window.setTimeout(() => { void finaliseRun() }, 250)
  }

  function noteRunOfferBoundary(): void {
    pushRunState()
    if (!savedRunSessionId && !isAudioArmed() && gatePassed() && !toastDismissed) {
      toastDismissed = true
      emitRunOffer()
    }
  }

  function initialiseRunCapture(): void {
    runMarks.length = 0
    runStartedAtIso = new Date().toISOString()
    runT0 = performance.now()
    runLastHash = hashSlideId()
    const active = activeSlide()
    runLastSlideIndex = activeSlideIndex()
    runForwardAdvances = 0
    runLastSlideReached = runLastSlideIndex >= 0 && runLastSlideIndex === allSlides().length - 1
    runLastReveal = hiddenCount(active)
    runLastHl = markCount(active)
    runMarks.push({ event: 'enter', slideId: runLastHash, tMs: 0 })
    pushRunState()
  }

  // ── The microphone ──────────────────────────────────────────────────────────
  // `mic` is the input in use: a real device (never Chromium's "default" entry) that the presenter
  // picked in the menu, or the one the capture last accepted a stream of. `wanted` is the input an
  // acquisition in flight is opening; it becomes `mic` only when the capture accepts that stream
  // (`accepted`), so an acquisition that times out or is overtaken never changes it. Record uses the
  // chosen input, else the built-in microphone with a notice, else nothing: the presenter picks
  // (shared/microphone-choice.ts). A resume or a reconnect opens exactly `mic`, or nothing.
  let mic: AudioInput | null = null
  let wanted: AudioInput | null = null
  let micOp = 0
  let rememberedMic = ctx.microphone
  const streamInputs = new WeakMap<MediaStream, AudioInput>()
  const micCbs: Array<(input: AudioInput) => void> = []
  const needMicCbs: Array<(missing: string) => void> = []
  const micWatch = createNewInputWatch()
  const stopStream = (s: MediaStream | null | undefined): void => { try { s?.getTracks().forEach((t) => t.stop()) } catch { /* ignore */ } }

  async function listDevices(): Promise<MediaDeviceInfo[]> {
    const md = navigator.mediaDevices
    if (!md || typeof md.enumerateDevices !== 'function') return []
    try { return await md.enumerateDevices() } catch { return [] }
  }

  // The device list with names and ids. Without the microphone permission Chromium hides them: the
  // permission is asked once, its stream is stopped at once and never recorded, and the list is read
  // again. Discovery only — which input is recorded is chosen from the list, by name.
  async function listNamedDevices(): Promise<MediaDeviceInfo[]> {
    const devices = await listDevices()
    if (ctx.testMode || !needsPermission(devices)) return devices
    try {
      stopStream(await navigator.mediaDevices.getUserMedia({ audio: true }))
    } catch {
      return devices
    }
    return listDevices()
  }

  async function microphones(): Promise<{ inputs: AudioInput[]; chosen: AudioInput | null }> {
    const devices = await listNamedDevices()
    const inputs = audioInputs(devices)
    // While recording: the input in use. Before: what Record would use now.
    const chosen = isAudioArmed() ? mic : inputForRecording(devices, rememberedMic, mic)?.input ?? null
    return { inputs, chosen }
  }

  // Opens exactly the input being acquired (`wanted`, else `mic`), found again in the current list
  // by id, group or name; never another one and never a "default" entry.
  async function getStream(): Promise<MediaStream> {
    if (ctx.testMode) return syntheticStream()
    const target = wanted ?? mic
    const input = findSameInput(audioInputs(await listDevices()), target)
    if (!input) throw new Error('input-gone')
    const stream = await navigator.mediaDevices.getUserMedia(exactInputConstraints(input))
    const track = typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks()[0] : undefined
    const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : {}
    // The stream must be that device (the browser reports the physical device it opened).
    if (settings.deviceId && settings.deviceId !== input.deviceId) { stopStream(stream); throw new Error('input-mismatch') }
    streamInputs.set(stream, { ...input, label: input.label || track?.label || '' })
    return stream
  }

  async function chooseMicrophone(input: AudioInput): Promise<boolean> {
    if (isPseudoInput(input)) return false
    const op = ++micOp
    if (state === 'recording' || state === 'paused') {
      // A new segment on the new input; if it cannot be opened, recording carries on as it was.
      const previous = mic
      if (capture.status().recovering) {
        await capture.reacquire()
        if (op !== micOp) return false
      }
      wanted = input
      await capture.switchInput()
      if (op !== micOp) return false // overtaken by a later pick: that one decides
      wanted = null
      if (capture.status().lost || !findSameInput([input], mic)) {
        emitError(`${inputName(input) || 'That microphone'} could not be opened. ${capture.status().lost ? 'Nothing is being recorded.' : `Recording carries on${previous ? ` with ${inputName(previous) || 'the microphone it had'}` : ''}.`}`)
        emitChange()
        return false
      }
    } else {
      mic = input
    }
    rememberedMic = inputName(input)
    void ipcRenderer.invoke('recording:set-microphone', rememberedMic).catch(() => {})
    emitChange()
    return true
  }

  async function previewMicrophone(input: AudioInput): Promise<MediaStream> {
    if (ctx.testMode) return syntheticStream()
    if (isPseudoInput(input)) throw new Error('not-a-device')
    return navigator.mediaDevices.getUserMedia(exactInputConstraints(input))
  }

  // A newly connected input is offered once per session (never the one in use).
  async function noteInputs(): Promise<void> {
    const fresh = micWatch.observe(audioInputs(await listDevices()), mic)
    for (const input of fresh) for (const cb of micCbs) { try { cb(input) } catch { /* a UI failure never stops recording */ } }
  }
  void noteInputs()
  try { navigator.mediaDevices?.addEventListener?.('devicechange', () => { void noteInputs() }) } catch { /* no device events here */ }

  // One start at a time (⇧R twice, or Record and the offer's Record): the second does nothing.
  let starting = false
  let startDone: Promise<void> = Promise.resolve()
  async function start(): Promise<void> {
    if (starting) return
    starting = true
    let ready: () => void = () => {}
    startDone = new Promise<void>(resolve => { ready = resolve })
    try { await startRecording() } finally { starting = false; ready() }
  }

  async function startRecording(): Promise<void> {
    // Allowed from idle and from the terminal states of a previous run (saved/error) so
    // ⇧R can begin a fresh recording without reloading the presenter. Not while a run is live
    // or waiting on a Keep/Discard choice.
    if (isAudioArmed() || state === 'saving') return
    // Which input to record, before anything starts: the chosen one, else the identified built-in
    // microphone (and the presenter is told), else none — the Microphone menu opens for a pick.
    let substituted = ''
    if (!ctx.testMode) {
      const pick = inputForRecording(await listNamedDevices(), rememberedMic, mic)
      if (isAudioArmed()) return
      if (!pick) {
        const missing = (mic && inputName(mic)) || inputName({ label: rememberedMic })
        for (const cb of needMicCbs) { try { cb(missing) } catch { /* a UI failure never stops presenting */ } }
        return
      }
      wanted = pick.input
      substituted = pick.missing
    }
    frozenDisplayMs = null
    saveResult = null
    savedRunSessionId = null
    savedRunKind = 'delivery'
    savedRunCanFinalise = false
    runMarks.length = 0
    rawMarks.length = 0
    // While the mic opens, the clock reads 0 (the capture stamps its first segment at 0). The
    // recording's origin — t0 for slide marks, the clock the gaps and stall use, and the Run's
    // startedAt — is when the first recorder actually starts, returned by capture.start().
    t0 = performance.now()
    pausedAccum = 0
    pauseStartRaw = null
    frozenDisplayMs = 0
    startedAtIso = new Date().toISOString()
    let origin: { perf: number; iso: string }
    try {
      // 1 s chunks stream to a file as they arrive (main, recording:stream-*); a lost input is
      // detected, reported and picked up again (present-audio-capture.ts).
      origin = await capture.start({
        talkSlug: ctx.talkSlug,
        talkTitle: ctx.talkTitle,
        startedAt: startedAtIso,
        timerTargetMin: ctx.timerTargetMin,
        pathwayId: ctx.pathwayId
      })
    } catch (e) {
      state = 'error'
      const missing = e instanceof Error && ['input-gone', 'input-mismatch'].includes(e.message)
      const name = inputName(wanted ?? mic) || 'That microphone'
      if (missing) for (const cb of needMicCbs) { try { cb(name) } catch { /* UI only */ } }
      emitError(missing ? `${name} isn't connected.` : e instanceof Error && e.message === 'codec'
        ? 'Recording could not start on this machine (codec unsupported). Presenting is unaffected.'
        : 'Microphone unavailable — enable mic access for TalkWeaver to record. Presenting is unaffected.')
      emitChange()
      // Reset to idle so a later attempt (after granting) can retry without reload.
      state = 'idle'
      frozenDisplayMs = null
      wanted = null
      return
    }
    wanted = null
    if (substituted) emitError(`${substituted} isn't connected; recording with the built-in microphone (${inputName(mic)}).`)
    t0 = origin.perf
    startedAtIso = origin.iso
    frozenDisplayMs = null
    // First mark: the slide we start on, at the recording origin. Baseline its reveal/highlight
    // state so an in-progress build isn't misread as a step the moment recording begins.
    lastHash = hashSlideId()
    const activeAtStart = document.querySelector('.slide.active')
    lastReveal = activeAtStart ? activeAtStart.querySelectorAll('.hidden-fragment').length : 0
    lastHl = activeAtStart ? activeAtStart.querySelectorAll('mark.hl-mark').length : 0
    rawMarks.push({ event: 'enter', slideId: lastHash, tMs: 0 })
    lastInk = ''
    noteInk(lastHash, 0)
    state = 'recording' // the audio origin is set; video offsets use this same live clock
    const runId = capture.sessionId()
    if (runId && ctx.layered) {
      // Device/renderer startup may stall. It must not hold the audio start/Stop gate.
      // The countdown's warmed surface was taken by a started picture; if the start failed, it closes now.
      const cool = (): void => { void ipcRenderer.invoke('recording:layers-cool').catch(() => {}) }
      void video.start(runId, captureChoice, cameraName, cameraDeviceId).then(() => {
        cool()
        if (capture.sessionId() === runId && (state === 'recording' || state === 'paused')) emitChange()
      }, error => {
        cool()
        if (capture.sessionId() === runId && (state === 'recording' || state === 'paused')) emitError(`Video capture could not start: ${String(error)}. Audio is being kept.`)
      })
    } else if (ctx.layered) {
      void ipcRenderer.invoke('recording:layers-cool').catch(() => {})
      video.unavailable()
      emitError('Video could not start because the Run folder could not be opened. Voice is held here and will be saved when you stop.')
    }
    state = 'recording'
    capture.checkpoint(rawMarks.slice())
    pushRunState()
    emitChange()
  }

  function pause(): void {
    if (state !== 'recording') return
    capture.pause()
    if (ctx.layered) video.pause()
    rawMarks.push({ event: 'pause', tMs: rawNow() })
    pauseStartRaw = rawNow()
    state = 'paused'
    emitChange()
  }

  function resume(): void {
    if (state !== 'paused') return
    const now = rawNow()
    rawMarks.push({ event: 'resume', tMs: now })
    if (pauseStartRaw !== null) { pausedAccum += now - pauseStartRaw; pauseStartRaw = null }
    state = 'recording'
    capture.resume()
    if (ctx.layered) video.resume()
    emitChange()
  }

  // One deadline covers Stop plus final flush; video can consume at most five seconds.
  let videoDeadline = 0
  let videoAbandoned = false
  async function boundedVideo(work: () => Promise<unknown>): Promise<void> {
    if (videoAbandoned) return
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([work(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Video drain timed out')), Math.max(0, videoDeadline - Date.now()))
      })])
    } catch (error) {
      videoAbandoned = true
      video.unavailable()
      throw error
    } finally { clearTimeout(timer) }
  }

  async function stop(forceKeep = false, discard = false): Promise<SaveResult | null> {
    if (starting) await startDone
    if (state !== 'recording' && state !== 'paused') return null
    // Close any open pause into the accumulator so displayMs freezes at the true length.
    if (pauseStartRaw !== null) { pausedAccum += rawNow() - pauseStartRaw; pauseStartRaw = null }
    rawMarks.push({ event: 'stop', tMs: rawNow() })
    frozenDisplayMs = Math.max(0, rawNow() - pausedAccum)

    // The capture closes the last segment (and any open gap) at the frozen length, and waits for
    // every chunk to reach main before the save names the files.
    stopping = true
    state = 'saving'; emitChange()
    // Stop the microphone now, while video drains; its tail must not grow after the user pressed Stop.
    const audioDone = capture.stop().then(audio => { pendingAudio = audio })
    videoDeadline = Date.now() + 5000; videoAbandoned = false
    let videoError: unknown = null
    try { if (ctx.layered && capture.sessionId()) await boundedVideo(() => video.stop()) } catch (error) { videoError = error }
    try { await audioDone } finally { stopping = false }
    pushRunState()
    if (videoError) video.unavailable()

    if (discard) { state = 'confirm'; await confirmSave(false); return saveResult }

    // A short recording is NEVER silently dropped — ask Keep/Discard first. At/above the
    // threshold it saves straight away (frozenDisplayMs is the pause-aware length).
    if (!forceKeep && frozenDisplayMs < ctx.discardThresholdMs) {
      state = 'confirm'
      emitChange()
      return null
    }
    return doSave(forceKeep)
  }

  // Persist the pending recording. `force` skips main's own discard check (a kept short run).
  async function doSave(force: boolean): Promise<SaveResult | null> {
    if (!pendingAudio) return null
    const audio = pendingAudio
    state = 'saving'
    pushRunState()
    emitChange()
    let result: SaveResult
    try {
      const payload: Record<string, unknown> = {
        talkSlug: ctx.talkSlug,
        talkTitle: ctx.talkTitle,
        startedAt: startedAtIso,
        rawMarks: rawMarks.slice(),
        timerTargetMin: ctx.timerTargetMin,
        pathwayId: ctx.pathwayId,
        wallClockMs: frozenDisplayMs ?? displayMs(),
        mode: 'recording',
        kind: 'delivery',
        force
      }
      payload.mimeType = audio.mimeType
      // Segments and gaps on the recording clock: the Run says how much audio it holds.
      payload.audioTimeline = { segments: audio.segments, gaps: audio.gaps, audioMs: audio.audioMs }
      if (audio.mode === 'stream') {
        payload.stream = { sessionId: audio.sessionId, tail: audio.tail }
      } else {
        payload.audio = await audio.blobs[0]?.arrayBuffer()
        payload.extraAudio = await Promise.all(audio.blobs.slice(1).map((b) => b.arrayBuffer()))
      }
      if (audio.sessionId && ctx.layered) {
        try { await boundedVideo(() => video.finish()) } catch { /* Voice saves with interrupted layers. */ }
      }
      const res = (await ipcRenderer.invoke('recording:save', payload)) as SaveResult
      result = res ?? { ok: false, error: 'no-response' }
    } catch (e) {
      result = { ok: false, error: String(e) }
    }
    // A changed main-process threshold may reject a clip the preload expected to keep.
    // Retain the captured audio until a kept save succeeds or the presenter discards it.
    if (result.discarded) result = { ok: false, error: 'Recording was not saved. Try saving again to keep it.' }
    if (result.ok) pendingAudio = null
    saveResult = result
    if (result.ok && !result.discarded && result.sessionId) {
      savedRunSessionId = result.sessionId
      savedRunKind = normaliseKind(result.kind)
      savedRunCanFinalise = false
    }
    if (!result.ok) {
      state = 'error'
      emitError(result.message ?? 'Recording could not be saved. Keep this presentation open and try saving again after checking disk space.')
    } else {
      state = 'saved'
      if (result.kept && result.message) emitError(result.message)
    }
    pushRunState()
    emitChange()
    return result
  }

  // Resolve a Keep/Discard on a short recording. Keep forces the save; Discard drops it.
  // A save that failed keeps the audio; this writes it elsewhere (main asks for a folder). The
  // pending audio stays held either way, so Retry still works afterwards.
  async function exportHeldAudio(): Promise<boolean> {
    const audio = pendingAudio
    if (!audio) return false
    try {
      const parts = audio.mode === 'stream'
        ? audio.tail.map((chunk) => ({ index: chunk.index, bytes: chunk.bytes }))
        : await Promise.all(audio.blobs.map(async (blob, index) => ({ index, bytes: await blob.arrayBuffer() })))
      const res = (await ipcRenderer.invoke('recording:export-held-audio', {
        sessionId: audio.mode === 'stream' ? audio.sessionId : null,
        talkSlug: ctx.talkSlug,
        parts
      })) as { ok?: boolean; error?: string } | undefined
      if (res?.ok) return true
      if (res?.error !== 'cancelled') emitError('The audio could not be written to that folder. It is still kept here; try another folder or Retry.')
    } catch {
      emitError('The audio could not be written to that folder. It is still kept here; try another folder or Retry.')
    }
    return false
  }

  async function confirmSave(keep: boolean): Promise<SaveResult | null> {
    if (state !== 'confirm' && !(state === 'error' && pendingAudio)) return null
    if (keep) return doSave(true)
    const dropped = pendingAudio
    if (ctx.layered && dropped?.sessionId) {
      try { await video.discard() } catch { /* Video must never prevent voice discard. */ }
    }
    // Audio already streamed to disk goes to the Trash (recoverable), never silently deleted.
    if (dropped?.mode === 'stream' && dropped.sessionId) {
      const result = await ipcRenderer.invoke('recording:stream-discard', { sessionId: dropped.sessionId })
      if (!result?.ok) throw Error('The take could not be discarded. Its audio is still kept.')
    }
    pendingAudio = null
    saveResult = { ok: true, discarded: true }
    state = 'idle'
    frozenDisplayMs = null
    initialiseRunCapture()
    pushRunState()
    emitChange()
    return saveResult
  }

  async function saveRun(kind: RunKind, plannedRunId?: string): Promise<SaveResult | null> {
    if (isAudioArmed()) return null
    if (savedRunSessionId) return setKind(kind)
    state = 'saving'
    pushRunState()
    emitChange()
    let result: SaveResult
    try {
      const res = (await ipcRenderer.invoke('recording:save', {
        talkSlug: ctx.talkSlug,
        talkTitle: ctx.talkTitle,
        startedAt: runStartedAtIso,
        rawMarks: runMarks.slice(),
        timerTargetMin: ctx.timerTargetMin,
        pathwayId: ctx.pathwayId,
        wallClockMs: runNow(),
        mode: 'run',
        kind,
        plannedRunId,
        force: true
      })) as SaveResult
      result = res ?? { ok: false, error: 'no-response' }
    } catch (e) {
      result = { ok: false, error: String(e) }
    }
    saveResult = result
    if (!result.ok) {
      state = 'error'
      emitError(result.message ?? 'Run could not be saved to History. Check disk space and try again.')
    } else if (!result.discarded && result.sessionId) {
      savedRunSessionId = result.sessionId
      savedRunKind = normaliseKind(result.kind ?? kind)
      savedRunCanFinalise = true
      state = 'saved'
      if (result.kept && result.message) emitError(result.message)
      scheduleFinalise()
    } else {
      state = 'idle'
    }
    pushRunState()
    emitChange()
    return result
  }

  async function setKind(kind: RunKind): Promise<SaveResult | null> {
    if (!savedRunSessionId) return saveRun(kind)
    await finaliseRun()
    let result: SaveResult
    try {
      const res = (await ipcRenderer.invoke('recording:set-kind', {
        talkSlug: ctx.talkSlug,
        sessionId: savedRunSessionId,
        kind
      })) as SaveResult
      result = res ?? { ok: false, error: 'no-response' }
    } catch (e) {
      result = { ok: false, error: String(e) }
    }
    saveResult = result.ok ? { ok: true, sessionId: savedRunSessionId, kind } : result
    if (result.ok) {
      savedRunKind = kind
      state = 'saved'
    } else {
      emitError('Run kind could not be changed. It is still saved.')
    }
    pushRunState()
    emitChange()
    return saveResult
  }

  async function finaliseRun(): Promise<void> {
    if (!savedRunSessionId || !savedRunCanFinalise || isAudioArmed()) return
    if (finaliseTimer !== null) {
      window.clearTimeout(finaliseTimer)
      finaliseTimer = null
    }
    try {
      await ipcRenderer.invoke('recording:finalise-run', {
        talkSlug: ctx.talkSlug,
        sessionId: savedRunSessionId,
        rawMarks: runMarks.slice(),
        endedAt: new Date().toISOString(),
        wallClockMs: runNow()
      })
    } catch {
      /* best-effort; the next mark/tick will retry */
    }
  }

  // Index-based (not hash-based) so the rule sees exactly "title slide → slide 2". A moment with
  // no active slide is ignored rather than read as leaving the title.
  function noteSlideIndexForStartOffer(idx: number): void {
    if (idx < 0 || idx === offerSlideIndex) return
    const t = performance.now()
    if (shouldOfferRecordingStart({
      titleArrivedAtMs: titleArrivedAt,
      nowMs: t,
      fromIndex: offerSlideIndex,
      toIndex: idx,
      recordingState: state,
      alreadyOffered: startOffered
    })) {
      startOffered = true
      emitStartOffer()
    }
    offerSlideIndex = idx
    titleArrivedAt = idx === 0 ? t : null
  }

  // Capture — poll the shared DOM (see file header for why not `hashchange`). Beyond slide
  // changes we watch the ACTIVE slide for in-slide animation: reveal build steps show/hide
  // `.hidden-fragment` items, and live highlights wrap text in `<mark.hl-mark>`. Both are real
  // DOM changes the runtime makes (no template edit), so replay can reproduce what was on screen.
  function checkState(): void {
    const now = hashSlideId()
    const active = activeSlide()
    const idx = activeSlideIndex()
    const slides = allSlides()
    const lastReachedNow = idx >= 0 && idx === slides.length - 1
    noteSlideIndexForStartOffer(idx)
    if (now !== lastHash) {
      lastHash = now
      // New slide — re-baseline reveal/highlight so entering never emits a spurious build step.
      lastReveal = hiddenCount(active)
      lastHl = markCount(active)
      if (state === 'recording') {
        rawMarks.push({ event: 'enter', slideId: now, tMs: rawNow() })
        emitChange()
      } else if (state === 'paused') {
        emitPausedMove()
      }
    }
    if (now !== runLastHash) {
      if (idx === runLastSlideIndex + 1) runForwardAdvances += 1
      runLastHash = now
      runLastSlideIndex = idx
      runLastReveal = hiddenCount(active)
      runLastHl = markCount(active)
      if (!isAudioArmed()) {
        runMarks.push({ event: 'enter', slideId: now, tMs: runNow() })
        scheduleFinalise()
      }
    }
    if (lastReachedNow && !runLastSlideReached) {
      runLastSlideReached = true
      noteRunOfferBoundary()
    }
    if (!active) {
      pushRunState()
      return
    }
    const hidden = hiddenCount(active)
    if (hidden !== lastReveal) {
      lastReveal = hidden
      if (state === 'recording') rawMarks.push({ event: 'reveal', slideId: now, hidden, tMs: rawNow() })
    }
    const marks = markCount(active)
    if (marks !== lastHl) {
      lastHl = marks
      if (state === 'recording') rawMarks.push(highlightMark(now, marks, rawNow(), currentHighlightRanges(active)))
    }
    if (state === 'recording') noteInk(now, rawNow())
    const runHidden = hiddenCount(active)
    if (!isAudioArmed() && runHidden !== runLastReveal) {
      runLastReveal = runHidden
      runMarks.push({ event: 'reveal', slideId: now, hidden: runHidden, tMs: runNow() })
      scheduleFinalise()
    }
    const runMarksCount = markCount(active)
    if (!isAudioArmed() && runMarksCount !== runLastHl) {
      runLastHl = runMarksCount
      runMarks.push(highlightMark(now, runMarksCount, runNow(), currentHighlightRanges(active)))
      scheduleFinalise()
    }
    if (gatePassed()) noteRunOfferBoundary()
  }
  const pollId = setInterval(checkState, 150)
  window.addEventListener('hashchange', checkState) // belt-and-braces for external hash changes
  const stateTickId = setInterval(() => {
    pushRunState()
    scheduleFinalise()
    // Checkpoint the clock and slide marks every second, alongside the streamed media.
    if (state === 'recording' || state === 'paused') capture.checkpoint(rawMarks.slice())
  }, 1000)
  window.addEventListener('beforeunload', () => {
    clearInterval(pollId)
    clearInterval(stateTickId)
    void finaliseRun()
  })
  ipcRenderer.on('recording:show-close-offer', (_event, offer?: PresentationCloseOffer) => emitCloseOffer(offer ?? { live: false, offerRunSave: true, audioArmed: isAudioArmed() }))
  noteSlideIndexForStartOffer(activeSlideIndex())
  initialiseRunCapture()

  ipcRenderer.on('recording:prepare-refresh', () => { void handover() })
  async function handover(): Promise<void> {
    if (starting || stopping || !['idle', 'saved', 'recording', 'paused'].includes(state)) {
      await ipcRenderer.invoke('recording:refresh-ready', null, 'Finish saving the take before refreshing.'); return
    }
    if (state === 'idle' || state === 'saved') { await ipcRenderer.invoke('recording:refresh-ready', null); return }
    try {
      const previous = state
      const end = displayMs()
      stopping = true
      state = 'saving'; emitChange()
      rawMarks.push({event:'refresh', tMs:rawNow()})
      capture.checkpoint(rawMarks.slice())
      const audio = await capture.stop()
      pendingAudio = audio
      frozenDisplayMs = end
      videoDeadline = Date.now() + 5000; videoAbandoned = false
      if (ctx.layered && audio.sessionId) {
        try { await boundedVideo(async () => {
          await video.stop()
          if (!videoAbandoned && capture.sessionId() === audio.sessionId) await video.handover(end)
        }) }
        catch {
          stopping = false
          const saved = await doSave(true)
          await ipcRenderer.invoke('recording:refresh-ready', null, saved?.ok
            ? 'Video hand-over timed out. The voice take was saved; refresh again when ready.'
            : 'Video hand-over timed out. Keep the presenter open and retry saving the held voice.')
          return
        }
      }
      if (audio.mode !== 'stream' || audio.tail.length) throw Error('Some audio is still held here. Stop and save before refreshing.')
      await ipcRenderer.invoke('recording:refresh-ready', {
        audio, previous, end, raw:rawNow(), pausedAccum, startedAtIso,
        rawMarks:rawMarks.slice(), at:Date.now(), cameraName, cameraDeviceId, captureChoice, microphone:mic
      })
    } catch (error) {
      pendingAudio ??= await capture.stop()
      stopping = false
      state = 'error'; emitError('Refresh could not finish. Captured files are kept; retry saving.'); emitChange()
      await ipcRenderer.invoke('recording:refresh-ready', null, String(error))
    }
  }
  async function restoreRefresh(): Promise<void> {
    const saved = await ipcRenderer.invoke('recording:refresh-restore')
    if (!saved?.audio || !['recording', 'paused'].includes(saved.previous)) return
    captureChoice = saved.captureChoice; cameraName = saved.cameraName; cameraDeviceId = saved.cameraDeviceId
    mic = saved.microphone; startedAtIso = saved.startedAtIso
    const gap = Math.max(0, Date.now() - saved.at)
    t0 = performance.now() - saved.raw - gap
    pausedAccum = saved.pausedAccum
    if (saved.previous === 'paused') pauseStartRaw = rawNow() - (saved.raw - saved.pausedAccum - saved.end) - gap
    state = saved.previous; frozenDisplayMs = null
    rawMarks.push(...saved.rawMarks, { event:'refreshed', tMs:rawNow() })
    const restored = await capture.restore(saved.audio, state === 'paused')
    if (ctx.layered && saved.audio.sessionId) {
      try {
        await video.start(saved.audio.sessionId, captureChoice, cameraName, cameraDeviceId, true)
        if (state === 'paused') video.pause()
      } catch (error) {
        if (ctx.testMode) console.warn('[recording:video-restore]', String(error))
        video.unavailable(); emitError('Video could not resume after refresh. Voice and captured files are kept.')
      }
    }
    if (state !== 'recording' && state !== 'paused') return
    capture.checkpoint(rawMarks.slice()); pushRunState(); emitChange()
    if (restored) {
      refreshedUntil = Date.now() + 4500; emitChange()
      setTimeout(emitChange, 4600)
    }
  }
  void restoreRefresh().catch(() => { emitError('Recording could not resume after refresh. Captured files will be recovered.'); state = 'error'; emitChange() })

  return {
    getState: () => state,
    displayMs,
    currentSlideId: () => lastHash,
    captureChoice: () => captureChoice,
    chooseCapture: choice => { if (!isAudioArmed() && !starting) { captureChoice = choice; void ipcRenderer.invoke('recording:capture-choice', choice); emitChange() } },
    checkedCamera: (name, deviceId) => { cameraName = name; cameraDeviceId = deviceId ?? '' },
    videoStatus: () => video.status(),
    refreshResumed: () => Date.now() < refreshedUntil,
    cameraStream: () => video.previewStream(),
    discardTake: async () => { if (state === 'recording' || state === 'paused') await stop(false, true) },
    markMistake: () => { if (state === 'recording' || state === 'paused') { rawMarks.push({ event: 'flag', slideId: hashSlideId(), tMs: rawNow() }); capture.checkpoint(rawMarks.slice()); emitChange() } },
    start,
    pause,
    resume,
    stop,
    confirmSave,
    onChange: (cb) => { changeCbs.push(cb) },
    onSlideMovedWhilePaused: (cb) => { pausedMoveCbs.push(cb) },
    onError: (cb) => { errorCbs.push(cb) },
    lastSave: () => saveResult,
    saveRun,
    plannedRuns: async () => {
      try {
        const rows = await ipcRenderer.invoke('recording:planned-runs', ctx.talkSlug, ctx.pathwayId)
        return Array.isArray(rows) ? rows as PlannedRunChoice[] : []
      } catch { return [] }
    },
    setKind,
    finaliseRun,
    talkSlug: () => ctx.talkSlug,
    currentKind: () => savedRunKind,
    runGate: () => ({
      gatePassed: gatePassed(),
      lastSlideReached: runLastSlideReached,
      wallMs: runNow(),
      forwardAdvances: runForwardAdvances,
      saved: !!savedRunSessionId,
      audioArmed: isAudioArmed()
    }),
    onRunOffer: (cb) => { runOfferCbs.push(cb) },
    onRecordingStartOffer: (cb) => { startOfferCbs.push(cb) },
    onCloseOffer: (cb) => { closeOfferCbs.push(cb) },
    audioStatus: () => capture.status(),
    exportHeldAudio,
    reacquireAudio: () => capture.reacquire(),
    microphones,
    chooseMicrophone,
    previewMicrophone,
    microphoneName: () => inputName(mic),
    onNewMicrophone: (cb) => { micCbs.push(cb) },
    onNeedMicrophone: (cb) => { needMicCbs.push(cb) },
    onAudio: (cb) => { audioCbs.push(cb) },
    closeWindow: async (liveAction) => {
      if (isAudioArmed()) throw new Error('Save the recording before closing the presentation.')
      await finaliseRun()
      const result = await ipcRenderer.invoke('recording:close-window', liveAction)
      if (!result?.ok) throw new Error(result?.error || 'The presentation could not be closed. Please try again.')
    }
  }
}

// ── Bootstrap ────────────────────────────────────────────────────────────────

let controller: RecorderController | null = null

async function init(): Promise<void> {
  mountPresentPageActivity()
  const ctx = await loadContext()
  controller = createRecorderController(ctx)
  mountRecUi(controller, ctx.layered === true)
  // The presenter view also gets the ⌘E "edit this slide" bridge (a plain presentation window gets
  // it via present-edit.ts). Mounted after the REC UI so both controls coexist.
  mountEditBridge()
  mountLiveBridge()
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', () => { void init() })
} else {
  void init()
}
