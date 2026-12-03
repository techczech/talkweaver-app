// Resolve only the active slide's paired surfaces. The live view host uses the same
// scroll protocol through its isolated-world executor.
import type { IpcMainEvent, WebContents } from 'electron'
import { PRESENT_PAGE_ACTIVITY } from '../shared/present-page-activity.ts'
import { PAGE_FOLLOW_TIMEOUT_MS, pageScrollFollower } from './page-scroll-follow.ts'
import { withDeadline, type DeadlineTimers } from './live-page-freeze.ts'
import { parseLivePageUrl } from './live-page-policy.ts'
import { isSrcdocUrl } from './navigation-guard.ts'

export const FOLLOW_SLOT_SCRIPT = 'window.__twPageFollowSlot?.() ?? null'
const FOLLOW_INTERVAL_MS = 200

type Slot = { key: string; kind: 'remote' | 'local' | 'saved'; width: number; height: number; frame?: number }

function slot(value: unknown): Slot | null {
  if (!value || typeof value !== 'object') return null
  const { key, kind, width, height, frame } = value as Slot
  if (typeof key !== 'string' || key.length > 64 || !/^tw-page-copy-\d+-(?:(?:saved|captured)-)?\d+$/.test(key)) return null
  if (kind !== 'remote' && kind !== 'local' && kind !== 'saved') return null
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 16384)) return null
  if (kind !== 'saved' && (typeof frame !== 'number' || !Number.isSafeInteger(frame) || frame < 0)) return null
  return { key, kind, width, height, frame }
}

function frameOf(contents: WebContents, slot: Slot): Electron.WebFrameMain | null {
  const frame = contents.mainFrame.frames[slot.frame ?? -1]
  if (!frame || frame.detached) return null
  return (slot.kind === 'local' ? isSrcdocUrl(frame.url) : /^https?:\/\//i.test(frame.url)) ? frame : null
}

function navigationFor(kind: Slot['kind'], from: string, to: string): string | null {
  if (kind === 'local') {
    // Both copies are the same opaque srcdoc. Only its fragment can be mirrored.
    const hash = new URL(to).hash
    if (new URL(from).hash === hash) return null
    return `location.hash = ${JSON.stringify(hash)}`
  }
  const here = parseLivePageUrl(from)
  const next = parseLivePageUrl(to)
  if (!here || !next || here.origin !== next.origin) return null
  // Use the frame's regular navigation so Electron's sandbox and request guards still apply.
  return `location.replace(${JSON.stringify(next.href)})`
}

type FollowTimers = DeadlineTimers & { setInterval: (callback: () => void, ms: number) => unknown; clearInterval: (handle: unknown) => void }
const NAVIGATION_EVENTS = ['did-start-navigation', 'did-frame-navigate', 'did-navigate-in-page'] as const
type NavigationEvent = typeof NAVIGATION_EVENTS[number]
type NavigationEvents = {
  on(event: NavigationEvent, listener: () => void): void
  removeListener(event: NavigationEvent, listener: () => void): void
}

export function followPairedPageFrames(source: WebContents, target: WebContents, timers: FollowTimers = globalThis as unknown as FollowTimers): () => void {
  const follow = pageScrollFollower(timers)
  const decks = [source, target] as (WebContents & NavigationEvents)[]
  let lastPresenterPage: { key: string; kind: Slot['kind']; url: string } | null = null
  let epoch = 0
  let pending = false
  let stopped = false
  let handle: unknown = null
  const navigated = (): void => { epoch++ }
  for (const deck of decks) for (const event of NAVIGATION_EVENTS) deck.on(event, navigated)

  const sleep = (): void => {
    if (handle === null) return
    timers.clearInterval(handle)
    handle = null
    lastPresenterPage = null
  }

  const stop = (): void => {
    if (stopped) return
    stopped = true
    sleep()
    if (!source.isDestroyed()) {
      source.ipc.removeListener(PRESENT_PAGE_ACTIVITY, activityChanged)
      source.removeListener('did-finish-load', wake)
    }
    for (const contents of decks) {
      if (contents.isDestroyed()) continue
      for (const event of NAVIGATION_EVENTS) contents.removeListener(event, navigated)
    }
  }

  const tick = async (): Promise<void> => {
    if (stopped || pending) return
    if (source.isDestroyed() || target.isDestroyed()) { stop(); return }
    const started = epoch
    const deadline = Date.now() + PAGE_FOLLOW_TIMEOUT_MS
    const current = (): boolean => !stopped && started === epoch && !source.isDestroyed() && !target.isDestroyed()
    pending = true
    try {
      const reports = await withDeadline(Promise.all([
        source.executeJavaScript(FOLLOW_SLOT_SCRIPT, false),
        target.executeJavaScript(FOLLOW_SLOT_SCRIPT, false),
      ]), deadline, Date.now, timers)
      if (!reports.ok) return
      if (!current()) return
      // An explicit inactive reply comes from a desktop deck with a working wake-up
      // bridge. A missing slot can also mean the current page is still mounting.
      if (reports.value[0] === false) { sleep(); return }
      const [pane, audience] = reports.value.map(slot)
      if (!pane || !audience || pane.key !== audience.key || pane.kind !== audience.kind) return

      const { key, kind, width, height } = audience
      if (pane.width !== width || pane.height !== height) {
        await withDeadline(source.executeJavaScript(`window.__twPageFollowSize?.(${JSON.stringify(key)}, ${width}, ${height})`, false), deadline, Date.now, timers)
        return // Wait for the copies to report the same layout before copying pixels.
      }
      const identity = `${started}:${key}:${width}:${height}`
      if (kind === 'saved') {
        lastPresenterPage = null
        const guarded = (code: string): string =>
          `window.__twPageFollowSlot?.()?.key === ${JSON.stringify(key)} ? ${code} : false`
        await follow({
          key: identity, savedView: true, current, deadline,
          read: code => source.executeJavaScript(guarded(code), false),
          write: code => target.executeJavaScript(guarded(code), false)
        })
        return
      }
      const readFrame = frameOf(source, pane)
      const writeFrame = frameOf(target, audience)
      if (!readFrame || !writeFrame || !current()) return
      const url = readFrame.url
      const targetUrl = writeFrame.url
      const route = url.replace(/#$/, '')
      const presenterChanged = lastPresenterPage?.key !== key || lastPresenterPage.kind !== kind || lastPresenterPage.url !== route
      // Audience redirects, reloads and dropped replies leave this presenter URL consumed.
      if (presenterChanged) lastPresenterPage = { key, kind, url: route }
      if (route !== targetUrl.replace(/#$/, '')) {
        const navigate = navigationFor(kind, targetUrl, url)
        if (!navigate) return
        if (presenterChanged) {
          await withDeadline(writeFrame.executeJavaScript(`(() => {
            if (location.href === ${JSON.stringify(targetUrl)}) { ${navigate} }
          })()`, false), deadline, Date.now, timers)
          return
        }
      }
      await follow({
        key: `${identity}:${url}:${targetUrl}:${readFrame.processId}:${readFrame.routingId}:${writeFrame.processId}:${writeFrame.routingId}`,
        current: () => current() && !readFrame.detached && !writeFrame.detached && readFrame.url === url && writeFrame.url === targetUrl,
        deadline,
        read: code => readFrame.executeJavaScript(code, false),
        write: code => writeFrame.executeJavaScript(`location.href === ${JSON.stringify(targetUrl)} ? ${code} : false`, false)
      })
    } catch {
      // The deck or a frame may have been replaced while the pair was being read.
    } finally { pending = false }
  }
  const wake = (): void => {
    if (!stopped && handle === null) handle = timers.setInterval(() => { void tick() }, FOLLOW_INTERVAL_MS)
  }
  const activityChanged = (event: IpcMainEvent): void => {
    if (source.isDestroyed() || event.senderFrame !== source.mainFrame) return
    // Reject a pending reply for the slide the deck just left.
    navigated()
    wake()
  }
  source.ipc.on(PRESENT_PAGE_ACTIVITY, activityChanged)
  source.on('did-finish-load', wake)
  wake()
  return stop
}
