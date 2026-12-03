import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ImageOff, LoaderCircle } from 'lucide-react'
import RevealPreviewBadge from './RevealPreviewBadge'
import { createVariantPictureQueue, isGreyMark, isRevealPicture, markSettled, pictureMarkUrl, type VariantPictureMarks, type VariantPictureQueue } from '../../../shared/variant-picture-queue'
import { LayoutVerbError, type SlideRef } from '../../../shared/layout-verbs'
import { panelEdit, type Design } from './rightPanelDesigns'
import { observePreviewVisibility } from './previewVisibility'

export interface PanelTry { text: string; label: string; whatChanges?: string; picture?: string }

export default function RightPanelPictures({ path, text, slide, layout, group, choices, columns = 3, onTry, onKeep, previewChoice, example, pendingPicture, checkedPictures, retainedPictures, currentPicture, currentPicturePending, trying, currentLabel = 'Current' }: {
  path: string
  text: string
  slide: SlideRef
  layout: string
  group: string
  choices: Design[]
  columns?: number | 'auto'
  onTry: (preview: PanelTry | null) => void
  onKeep: (design: Design) => void
  previewChoice?: (design: Design) => string
  example?: { kind: 'theme' | 'titles'; text: string; choose: (design: Design) => string }
  pendingPicture?: (design: Design) => ReactNode
  checkedPictures?: VariantPictureMarks
  retainedPictures?: VariantPictureMarks
  currentPicture?: string
  currentPicturePending?: boolean
  trying?: string
  currentLabel?: string
}) {
  const root = useRef<HTMLDivElement>(null)
  const showDesignTooltip = group.startsWith('design') || group.startsWith('gallery-')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pointerTile = useRef<HTMLButtonElement | null>(null)
  const [visibility, setVisibility] = useState<{ choices: string; keys: ReadonlySet<number> }>()
  const queueRef = useRef<VariantPictureQueue<Design[]> | undefined>(undefined)
  const [failedCurrent, setFailedCurrent] = useState<string>()
  const usableCurrent = currentPicture === failedCurrent ? undefined : currentPicture
  const [local, setLocal] = useState<{ path: string; slide: string; text: string; marks: VariantPictureMarks; fresh: Set<string> }>()
  const slideKey = typeof slide === 'string' ? slide : `line:${slide.headingLine}`
  const marks = local?.path === path && local.slide === slideKey ? local.marks : {}
  const choicesKey = JSON.stringify(choices)
  const visibleKeys = visibility?.choices === choicesKey ? visibility.keys : undefined
  const hasCurrentPicture = Boolean(usableCurrent || currentPicturePending)
  const pictureText = example?.text ?? text
  const exampleKind = example?.kind
  const candidate = (design: Design): string => design.current && !design.reapply ? text
    : previewChoice ? previewChoice(design) : panelEdit(text, slide, design, layout, true)

  useEffect(() => {
    const element = root.current
    if (exampleKind || !element) return
    const visible = new Set<number>()
    setVisibility({ choices: choicesKey, keys: new Set() })
    const stops = Array.from(element.querySelectorAll(':scope > .tw-right-picture'), (tile, index) =>
      observePreviewVisibility(tile, shown => {
        if (shown === visible.has(index)) return
        if (shown) visible.add(index); else visible.delete(index)
        setVisibility({ choices: choicesKey, keys: new Set(visible) })
      }))
    return () => stops.forEach(stop => stop())
  }, [exampleKind, choicesKey])
  useEffect(() => {
    if (!window.tw?.talk?.layoutVariantThumbnail) return
    const batchId = crypto.randomUUID()
    const queue = createVariantPictureQueue<Design[]>(
      async (key, options) => {
        try {
          const design = options[Number(key)]
          const variant = example ? example.choose(design) : candidate(design)
          const requestKey = example ? 'talk-design-' + example.kind + '-' + key : 'panel:' + group + ':' + key
          const result = await window.tw.talk.layoutVariantThumbnail(path, variant, slide, '', undefined, requestKey, batchId)
          if (example && result?.status === 'ok') {
            const image = new Image()
            image.src = result.url
            try { await image.decode() } catch { return { status: 'failed', slideId: slideKey } }
          }
          return result
        } catch (error) {
          if (example) return { status: 'failed', slideId: slideKey }
          return { status: 'cannot-take', slideId: slideKey,
            reason: error instanceof LayoutVerbError ? error.reason ?? 'Unavailable for this slide' : 'Unavailable for this slide' }
        }
      },
      (key, mark) => setLocal(previous => {
        const sameSlide = previous?.path === path && previous.slide === slideKey ? previous : undefined
        const label = choices[Number(key)].label
        const fresh = new Set(sameSlide?.text === pictureText ? sameSlide.fresh : undefined).add(label)
        return { path, slide: slideKey, text: pictureText, fresh, marks: markSettled(sameSlide?.marks ?? {}, label, mark) }
      })
    )
    queue.reset(slideKey + pictureText, choices, slideKey)
    queueRef.current = queue
    // Release the old batch when candidates or the slide change, as well as when the panel closes.
    return () => {
      queue.dispose()
      queueRef.current = undefined
      window.tw.talk.releaseLayoutVariantBatch?.(batchId)
    }
  }, [path, choicesKey, pictureText, slideKey, layout, group, exampleKind]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const queue = queueRef.current
    if (!queue) return
    const wanted = choices.flatMap((design, index) =>
      (!exampleKind && !visibleKeys?.has(index)) || design.unavailable || design.check ||
      (design.current && hasCurrentPicture) ? [] : [String(index)])
    // Stop queued work for tiles that have left the viewport before adding new work.
    queue.want([])
    if (!wanted.length) return
    const start = setTimeout(() => queue.want(wanted), exampleKind || group.startsWith('gallery-') || choices.some(design => design.current) ? 0 : 180)
    return () => clearTimeout(start)
  }, [visibleKeys, path, choicesKey, pictureText, slideKey, layout, group, hasCurrentPicture, exampleKind]) // eslint-disable-line react-hooks/exhaustive-deps

  const stop = (): void => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    onTry(null)
  }
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [text, slideKey])
  return <div ref={root} className="tw-right-pictures" data-talk-design-sample={exampleKind}
    style={columns === 'auto' ? undefined : { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
    {choices.map((design, index) => {
      const waiting = !!design.check && !pictureMarkUrl(checkedPictures?.[design.label])
      const mark = (design.current && usableCurrent) || (design.check
        ? checkedPictures?.[design.label] ?? retainedPictures?.[design.label]
        : marks[design.label] ?? retainedPictures?.[design.label])
      const reason = design.unavailable ?? (isGreyMark(mark) ? mark.reason : undefined)
      const tryIt = (button: HTMLButtonElement): void => {
        stop()
        if (waiting || reason || design.current) return
        timer.current = setTimeout(() => {
          try {
            const next = candidate(design)
            const fresh = design.check ? checkedPictures?.[design.label]
              : local?.text === text && local.fresh.has(design.label) ? marks[design.label] : undefined
            const image = button.querySelector('img')
            const picture = !exampleKind && image?.complete && image.naturalWidth && image.getAttribute('src') === pictureMarkUrl(fresh)
              ? image.src : undefined
            if (next !== text) onTry({ text: next, label: design.label, picture, whatChanges: design.structure ? design.why : undefined })
          } catch { /* the choice is no longer available for this text */ }
        }, 120)
      }
      return <button type="button" key={design.label} aria-pressed={!!design.current} disabled={!!reason || waiting}
        aria-disabled={design.ariaDisabled || undefined}
        aria-busy={(exampleKind || showDesignTooltip) && mark === undefined ? true : undefined}
        className="tw-right-picture" data-trying={trying === design.label || undefined}
        title={showDesignTooltip ? [design.label, design.why ?? reason].filter(Boolean).join(' · ') : undefined}
        onPointerMove={event => {
          // Applying a design can regroup tiles beneath a stationary pointer.
          if (pointerTile.current === event.currentTarget) return
          pointerTile.current = event.currentTarget
          tryIt(event.currentTarget)
        }}
        onPointerLeave={() => { pointerTile.current = null; stop() }}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) tryIt(event.currentTarget) }} onBlur={stop}
        onClick={() => { stop(); if (!design.current || design.reapply) onKeep(design) }}>
        {design.current && <span className="tw-right-current">{currentLabel}</span>}
        <PanelPicture key={slideKey} mark={mark} current={design.current} visible={!!exampleKind || !!visibleKeys?.has(index)}
          onDecodeError={design.current && usableCurrent ? () => setFailedCurrent(usableCurrent) : undefined}
          fallback={pendingPicture?.(design) ?? ((exampleKind || showDesignTooltip) &&
            <LoaderCircle size={16} className="tw-right-picture-loading" />)} />
        <strong>{design.label}</strong>
        {(!design.ariaDisabled && (reason || mark === null || design.why)) && <small>{reason ?? (mark === null ? 'Preview unavailable' : design.why)}</small>}
      </button>
    })}
  </div>
}

function PanelPicture({ mark, fallback, current, onDecodeError, visible }: {
  mark: VariantPictureMarks[string] | undefined
  fallback?: ReactNode
  current?: boolean
  onDecodeError?: () => void
  visible: boolean
}) {
  const [ready, setReady] = useState<VariantPictureMarks[string]>()
  useEffect(() => {
    const url = pictureMarkUrl(mark)
    if (!url || !visible || mark === ready) return
    let cancelled = false
    const image = new Image()
    image.src = url
    void image.decode().then(() => {
      if (!cancelled && image.naturalWidth) setReady(mark)
    }, () => { if (!cancelled) onDecodeError?.() })
    return () => { cancelled = true }
  }, [mark, visible]) // eslint-disable-line react-hooks/exhaustive-deps
  const url = pictureMarkUrl(ready)
  const reveal = isRevealPicture(ready) ? ready : undefined
  return <span className="tw-right-picture-frame" aria-hidden={reveal ? undefined : true}>
    {url ? <img src={url} alt="" draggable={false} /> : mark === null ? (!current && <ImageOff size={16} />) : fallback}
    {reveal && <RevealPreviewBadge count={reveal.revealSteps} />}
  </span>
}
