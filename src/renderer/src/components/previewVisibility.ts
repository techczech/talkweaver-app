// A single viewport observer serves the editor's preview cards. Rotating one
// card into view should not install an observer for every slide in the talk.
const listeners = new Map<Element, (visible: boolean) => void>()
let observer: IntersectionObserver | undefined

export function observePreviewVisibility(element: Element, changed: (visible: boolean) => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    changed(true)
    return () => {}
  }
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting)
  }, { rootMargin: '120px' })
  listeners.set(element, changed)
  observer.observe(element)
  return () => {
    observer?.unobserve(element)
    listeners.delete(element)
    if (!listeners.size) {
      observer?.disconnect()
      observer = undefined
    }
  }
}
