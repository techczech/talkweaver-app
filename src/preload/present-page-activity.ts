import { ipcRenderer } from 'electron'
import { PRESENT_PAGE_ACTIVITY } from '../shared/present-page-activity'

/** A wake-up only. Main asks the top-level deck for the authoritative scroll surface. */
export function mountPresentPageActivity(): void {
  if (location.protocol !== 'file:') return
  const query = new URLSearchParams(location.search)
  if (query.get('livepage') !== '1' || query.get('audience') === '1') return
  if (typeof process === 'undefined' || !process.isMainFrame) return
  const root = document.documentElement
  const observer = new MutationObserver(() => ipcRenderer.send(PRESENT_PAGE_ACTIVITY))
  observer.observe(root, { attributes: true, attributeFilter: ['data-tw-page-activity'] })
  root.dataset.twPageActivityBridge = '1'
  ipcRenderer.send(PRESENT_PAGE_ACTIVITY)
}
