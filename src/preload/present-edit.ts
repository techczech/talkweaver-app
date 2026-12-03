/// <reference lib="dom" />
// Preload entry for a plain presentation window. Mounts the ⌘E edit bridge and
// the desktop page-activity signal. The recorder preload does the same for the presenter.

import { mountEditBridge } from './present-edit-bridge'
import { mountPresentPageActivity } from './present-page-activity'

function mount(): void {
  mountPresentPageActivity()
  mountEditBridge()
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', mount, { once: true })
} else {
  mount()
}
