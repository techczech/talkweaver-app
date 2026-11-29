import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { windowPictureSlots } from '../../../shared/variant-picture-queue'
import { FIXED_DECK_HEIGHT, FIXED_DECK_SANDBOX, FIXED_DECK_WIDTH, fixedDeckScale } from './fixedDeckPreviewModel'

import RevealPreviewBadge from './RevealPreviewBadge'

export interface RevealPreviewStep {
  src: string
  count: number
  step: number
}

interface Props {
  src?: string
  keepFrame?: boolean
  trying?: { label: string; picture?: string } | null
  applying?: string | null
  compiling?: boolean
  prioritisePreview?: boolean
  title: string
  className?: string
  iframeRef?: RefObject<HTMLIFrameElement>
  onOpenReveal?: () => void
  onRevealStep?: (step: RevealPreviewStep) => void
  readOnly?: boolean
  onFrameLoad?: () => void
}

/** A physical 16:9 stage containing one fixed 1280×720 logical deck viewport. */
export default function FixedDeckPreview({ src, keepFrame = false, trying, applying, compiling, prioritisePreview, title, className = '', iframeRef, onRevealStep, onOpenReveal, readOnly = false, onFrameLoad }: Props) {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const localFrame = useRef<HTMLIFrameElement>(null)
  const loadingFrame = useRef<HTMLIFrameElement>(null)
  const frame = iframeRef ?? localFrame
  const [retained, setRetained] = useState(src)
  const documentOf = (url?: string): string | undefined => url?.split('#')[0]
  const shown = !keepFrame || !src || !retained || documentOf(src) === documentOf(retained) ? src : retained
  const incoming = shown === src ? undefined : src
  useLayoutEffect(() => {
    if (!prioritisePreview || !shown || !(compiling || incoming)) return
    // Variants share the authoring worker and can also compete with the replacement frame's paint.
    // If an iframe never reports ready (e.g. a broken resource), the tile queues still recover.
    const resume = windowPictureSlots.pause()
    const fallback = incoming && setTimeout(resume, 1000)
    return () => { if (fallback) clearTimeout(fallback); resume() }
  }, [prioritisePreview, shown, compiling, incoming])
  const lastTry = useRef<Props['trying']>()
  const applyPending = applying && (compiling || incoming)
  const picture = trying?.picture ?? (applyPending && lastTry.current?.label === applying ? lastTry.current?.picture : undefined)
  useLayoutEffect(() => {
    if (trying?.picture) lastTry.current = trying
    else if (!applyPending) lastTry.current = undefined
  }, [trying, applyPending])
  const desired = useRef(src)
  desired.current = src
  useLayoutEffect(() => {
    if (!incoming) setRetained(src)
  }, [src, incoming])

  const [scale, setScale] = useState(0)
  const [playableSrc, setPlayableSrc] = useState<string>()
  const [reveal, setReveal] = useState<RevealPreviewStep & { revealCount: number }>()
  const stagedReveal = useRef<typeof reveal>(undefined)

  useLayoutEffect(() => {
    const receive = (event: MessageEvent): void => {
      const data = event.data
      const staging = incoming && event.source === loadingFrame.current?.contentWindow
      const source = staging ? incoming : event.source === frame.current?.contentWindow ? shown : undefined
      if (!source || typeof data?.url !== 'string' || typeof data.slideId !== 'string') return
      const expected = new URL(source, location.href)
      if (
          data.url.split('#')[0] !== expected.href.split('#')[0] ||
          (expected.hash && expected.hash !== '#' + encodeURIComponent(data.slideId))) return
      if (data.type === 'tw-preview-ready' && staging && desired.current === source) {
        setRetained(source)
        return
      }
      if (data.type === 'tw-preview-video') {
        if (!staging) setPlayableSrc(data.playable === true ? source : undefined)
        return
      }
      if (data.type !== 'tw-preview-reveal') return
      if (data.enabled === true && Number.isSafeInteger(data.count) && data.count >= 0 &&
          Number.isSafeInteger(data.revealCount) && data.revealCount >= 0 && data.revealCount <= data.count &&
          Number.isSafeInteger(data.step) && data.step >= 0 && data.step <= data.count) {
        const status = { src: source, count: data.count, step: data.step, revealCount: data.revealCount }
        if (staging) stagedReveal.current = status
        else {
          setReveal(status)
          onRevealStep?.(status)
        }
      } else if (!staging) setReveal(undefined)
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [frame, shown, incoming, onRevealStep])

  const inert = readOnly && (shown === undefined || playableSrc !== shown)

  // Send the physical scale as the stage changes so the controls remain legible in the Inspector.
  function enableVideo(): void {
    frame.current?.contentWindow?.postMessage({ type: 'tw-enable-preview-video', scale }, '*')
  }

  useLayoutEffect(enableVideo, [frame, scale, shown])
  useLayoutEffect(() => {
    if (!keepFrame || !shown) return
    if (stagedReveal.current?.src === shown) {
      setReveal(stagedReveal.current)
      onRevealStep?.(stagedReveal.current)
      stagedReveal.current = undefined
    }
    onFrameLoad?.()
  }, [keepFrame, shown, onRevealStep, onFrameLoad])


  useLayoutEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const update = (): void => setScale(fixedDeckScale(stage.clientWidth))
    update()
    const observer = new ResizeObserver(update)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={stageRef}
      className={`tw-fixed-deck-preview ${className}`.trim()}
      style={{ ['--tw-fixed-deck-scale' as string]: scale }}
    >
      <div
        className="tw-fixed-deck-preview__canvas"
        style={{ width: FIXED_DECK_WIDTH, height: FIXED_DECK_HEIGHT }}
      >
        {(incoming ? [shown, incoming] : [shown]).map(url => {
          const staging = url === incoming && incoming !== undefined
          return <iframe
            key={keepFrame ? documentOf(url) ?? '' : 'frame'}
            ref={staging ? loadingFrame : frame}
            title={staging ? undefined : title}
            src={url}
            aria-hidden={staging || undefined}
            onLoad={event => {
              if (!staging) { enableVideo(); onFrameLoad?.(); return }
              if (url?.startsWith('twpresent:')) return // the preview reports its own paint readiness
              const node = event.currentTarget
              // Loaded documents get a paint turn before replacing the on-screen frame.
              requestAnimationFrame(() => requestAnimationFrame(() => {
                if (node.isConnected && desired.current === url) setRetained(url)
              }))
            }}
            // twpresent has its own origin. The sandbox also removes dialogs, downloads
            // and the ability to navigate the editor, which holds window.tw.
            sandbox={FIXED_DECK_SANDBOX}
            allowFullScreen
            tabIndex={staging || inert ? -1 : undefined}
            style={staging ? { position: 'absolute', inset: 0, visibility: 'hidden', pointerEvents: 'none' }
              : inert ? { pointerEvents: 'none' } : undefined}
            width={FIXED_DECK_WIDTH}
            height={FIXED_DECK_HEIGHT}
          />
        })}
      </div>
      {picture && <img className="tw-try-picture" src={picture} alt="" />}
      {reveal && reveal.src === shown && <RevealPreviewBadge count={onOpenReveal ? reveal.revealCount : undefined} onOpen={onOpenReveal} />}
    </div>
  )
}
