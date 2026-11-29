export interface SlideSearchPreviewMatch {
  slideId: string
  kind: string
  before: string
  match: string
  after: string
  picture?: string
  row?: number
}

/** Runs in the authoring preview's own origin. Place an overlay over visible artwork without
 * changing the content or advancing reveal steps. The editor shows the source for hidden content. */
function installSearchPreview(): void {
  let marks: HTMLElement[] = []
  let request: SlideSearchPreviewMatch | null = null
  const visible = (element: Element): boolean => {
    const rect = element.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && element.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  }

  function paint(): void {
    marks.forEach(mark => mark.remove())
    marks = []
    const slide = document.querySelector<HTMLElement>('.slide.active')
    const hit = request
    if (!slide || !hit || slide.dataset.id !== hit.slideId) return
    function ring(rect: DOMRect): void {
      if (!rect.width || !rect.height) return
      const marker = document.createElement('span')
      marker.setAttribute('data-tw-search-match', '')
      marker.setAttribute('aria-hidden', 'true')
      Object.assign(marker.style, {
        position: 'fixed', pointerEvents: 'none', zIndex: '2147483647',
        left: `${rect.left - 2}px`, top: `${rect.top - 2}px`,
        width: `${rect.width + 4}px`, height: `${rect.height + 4}px`,
        borderRadius: '4px', boxShadow: '0 0 0 3px #f1a21b, inset 0 0 0 1px #fff4bd'
      })
      document.body.append(marker)
      marks.push(marker)
    }

    if (hit.picture && hit.kind !== 'picture-caption') {
      const filename = hit.picture.split('/').at(-1)
      const image = Array.from(slide.querySelectorAll('img')).find(image => {
        if (!visible(image)) return false
        const source = image.getAttribute('src')?.split(/[?#]/)[0]
        return !!source && (source.endsWith('/' + encodeURIComponent(filename ?? '')) || source.split('/').at(-1) === filename)
      })
      if (image) { ring(image.getBoundingClientRect()); return }
    }

    if (hit.kind === 'notes' || hit.kind === 'comment' || hit.kind === 'picture-ocr' || hit.kind === 'picture-file') return
    const selector = hit.kind === 'title' ? 'h1, h2, h3' : hit.kind === 'table' ? 'th, td'
      : hit.kind === 'picture-caption' ? 'figcaption' : 'p, li, blockquote, text, figcaption, button, .widget-card'
    const needle = hit.match
    if (!needle) return
    let best: { range: Range; score: number } | undefined
    for (const element of Array.from(slide.querySelectorAll(selector))) {
      if (!visible(element)) continue
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      const leaves: { node: Text; at: number }[] = []
      let text = ''
      for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
        leaves.push({ node, at: text.length })
        text += node.data
      }
      for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
        const end = at + needle.length
        let first: typeof leaves[number] | undefined
        let last: typeof leaves[number] | undefined
        for (const leaf of leaves) {
          if (leaf.at >= end) break
          if (leaf.at <= at) first = leaf
          last = leaf
        }
        if (!first || !last || !visible(first.node.parentElement!) || !visible(last.node.parentElement!)) continue
        const before = hit.before.toLowerCase().replace(/^…/, '').trimStart()
        const after = hit.after.toLowerCase().replace(/…$/, '').trimEnd()
        const onSourceRow = hit.row != null && element.closest('tr')?.rowIndex === hit.row - 1
        let score = onSourceRow ? before.length + after.length + 1 : 0
        for (let i = 1; i <= before.length && text.slice(0, at).toLowerCase().endsWith(before.slice(-i)); i++) score++
        for (let i = 1; i <= after.length && text.slice(end).toLowerCase().startsWith(after.slice(0, i)); i++) score++
        if (best && best.score >= score) continue
        const range = document.createRange()
        range.setStart(first.node, at - first.at)
        range.setEnd(last.node, end - last.at)
        best = { range, score }
      }
    }
    if (best) Array.from(best.range.getClientRects()).forEach(ring)
  }

  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.type !== 'tw-preview-search-match') return
    request = event.data.match
    paint()
  })
  window.addEventListener('hashchange', () => requestAnimationFrame(paint))
  document.addEventListener('tw-preview-painted', paint)
}

export const AUTHORING_SEARCH_BRIDGE = `<script data-tw-preview-search>(${installSearchPreview.toString()})()</script>`
