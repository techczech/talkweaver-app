import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SlidePreviewSurface } from '../../../shared/slide-preview'

const PREVIEW_DEBOUNCE_MS = 300
const FOCUSED_EDIT_PAUSE_MS = 110
const FOCUSED_IDLE_EDIT_PAUSE_MS = 60

type PreviewResult = { path: string; text: string; url: string | null }

/** Keep a full navigation document and use a selected picture while its revision is compiling. */
export function useLiveSlidePreview(outlinePath: string, outlineContent: string, slideId: string, surface: SlidePreviewSurface = 'detail', authoring?: { headingLine: number | null; immediate?: boolean }) {
  const [deck, setDeck] = useState<PreviewResult | null>(null)
  const [focused, setFocused] = useState<(PreviewResult & { slideId: string }) | null>(null)
  const lastFocusedEdit = useRef<{ path: string; text: string; at: number; due: number } | null>(null)
  const lastPicture = useRef<{ path: string; slideId: string; url: string } | null>(null)
  const deckForPath = deck?.path === outlinePath ? deck : null
  const currentDeck = deckForPath?.text === outlineContent ? deckForPath : null
  const deckUrl = currentDeck?.url
  const immediate = !!(authoring?.immediate && slideId)
  const targetId = authoring && (deckForPath || immediate) && !deckUrl ? slideId : ''
  const headingLine = targetId ? authoring?.headingLine ?? undefined : undefined
  const currentFocus = focused?.path === outlinePath && focused.text === outlineContent && focused.slideId === slideId ? focused : null
  // An id derived from a heading can change before the workspace's projection rows arrive.
  const fragment = !deckUrl ? currentFocus?.url?.split('#')[1] ?? encodeURIComponent(slideId) : encodeURIComponent(slideId)
  const source = deckUrl ?? currentFocus?.url
  const readyUrl = source ? `${source.split('#')[0]}${fragment ? `#${fragment}` : ''}` : null
  const previewErr = !outlineContent || (immediate && currentFocus?.url === null) ||
    (currentDeck?.url === null && (!targetId || currentFocus?.url === null))
  const previous = lastPicture.current
  const retainedUrl = previous?.path === outlinePath && previous.slideId === slideId ? previous.url : null
  const previewUrl = outlineContent ? readyUrl ?? retainedUrl : null
  const compiling = !previewErr && !readyUrl

  useLayoutEffect(() => {
    if (readyUrl) lastPicture.current = { path: outlinePath, slideId, url: readyUrl }
    else if (!previewUrl) lastPicture.current = null
  }, [outlinePath, slideId, readyUrl, previewUrl])

  useEffect(() => {
    if (!outlineContent || immediate || currentDeck) return
    let cancelled = false
    const timer = setTimeout(async () => {
      let url: string | null = null
      try { url = await window.tw.slide.renderPreview(outlinePath, outlineContent, surface) } catch { /* show the preview error */ }
      if (!cancelled) setDeck({ path: outlinePath, text: outlineContent, url })
    }, deckForPath ? PREVIEW_DEBOUNCE_MS : 0)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [outlinePath, outlineContent, surface, immediate, currentDeck])

  useEffect(() => {
    if (!outlineContent || !targetId || currentFocus) return
    let pause = 0
    if (!immediate) {
      const now = performance.now()
      let edit = lastFocusedEdit.current
      if (edit?.path !== outlinePath || edit.text !== outlineContent) {
        // An isolated edit can draw sooner. During a typing burst keep the longer pause,
        // and reuse its deadline if projection updates retarget the same revision.
        const rapid = edit?.path === outlinePath && now - edit.at < FOCUSED_EDIT_PAUSE_MS
        edit = { path: outlinePath, text: outlineContent, at: now,
          due: now + (rapid ? FOCUSED_EDIT_PAUSE_MS : FOCUSED_IDLE_EDIT_PAUSE_MS) }
        lastFocusedEdit.current = edit
      }
      pause = Math.max(0, edit.due - now)
    }
    let cancelled = false
    let pending = false
    const timer = setTimeout(async () => {
      let url: string | null = null
      try {
        pending = true
        url = await window.tw.slide.renderPreview(outlinePath, outlineContent, surface, {
          slideId: targetId, headingLine, fallbackToDeck: immediate
        })
      } catch { /* keep the last drawn frame */ }
      pending = false
      if (!cancelled) setFocused({ path: outlinePath, text: outlineContent, slideId: targetId, url })
    }, pause)
    return () => {
      cancelled = true
      clearTimeout(timer)
      if (pending) window.tw.slide.cancelFocusedPreview?.(surface)
    }
  }, [outlinePath, outlineContent, surface, targetId, headingLine, immediate, currentFocus])

  return { previewUrl, compiling, previewErr }
}
