import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { launchEditorTestBrowser } from './lib/editor-test-browser.mjs'

const bundle = await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import { useState } from 'react'
import { UPDATE_IDENTITY } from './src/shared/update-identity.ts'
import { createRoot } from 'react-dom/client'
import StatusBar from './src/renderer/src/components/StatusBar.tsx'
import Toasts from './src/renderer/src/components/Toasts.tsx'
import { OutlineDiskChangeChip } from './src/renderer/src/components/OutlineDiskChangeBar.tsx'
import VaultExplorer from './src/renderer/src/components/vault-gallery/VaultExplorer.tsx'
import { installMock } from './src/renderer/src/tw-mock.ts'
import { notify } from './src/renderer/src/lib/notify.ts'
import { runCheckForUpdates } from './src/renderer/src/lib/updateNotices.ts'
import './src/renderer/src/styles.css'
import './src/renderer/src/update-notices.css'

installMock()
window.calls = []
const version = '0.50.1-alpha.1'
const latest = { version, released: '2026-11-29', summary: ['An update.'],
  notes: 'https://talkweaver.app/whats-new#' + version, download: {} }
let snapshot = { running: '0.50.0', mark: latest, busy: false,
  state: { latest, lastResult: 'newer' }, refusal: null, file: { size: 275_000_000 },
  source: 'website', platform: 'darwin', enabled: true, checking: false, waiting: false,
  install: { phase: 'idle' }, whatsNew: null, blockers: [], identity: UPDATE_IDENTITY }
const listeners = new Set()
window.tw.updates = {
  get: async () => snapshot, check: async () => snapshot,
  onChange: listener => { listeners.add(listener); return () => listeners.delete(listener) },
  update: async version => {
    window.calls.push(['update', version])
    snapshot = { ...snapshot, install: { phase: 'downloading', version, received: 0, total: snapshot.file.size } }
    for (const listener of listeners) listener(snapshot)
    return snapshot
  },
  openNotes: async version => { window.calls.push(['notes', version]) }
}
window.checkForUpdates = runCheckForUpdates
window.undoNotice = () => notify('Slide deleted.', 'info', 'undo-test', {
  label: 'Undo', onAction: () => window.calls.push('undo')
}, 'expanded')
const recovery = { kind: 'recovery', outlinePath: '/fixture/outline.md', hash: 'recovery', changedAt: 0 }
function Fixture() {
  const [explorer, setExplorer] = useState(true)
  window.toggleExplorer = setExplorer
  return <div className="app-shell">
    {explorer && <VaultExplorer searchRef={{ current: null }} actions={{
      start: async () => null, chooseVault: () => {}, importPowerPoint: () => {},
      examples: async () => { window.calls.push('examples'); return null }
    }} onOpen={async () => false} onDefaultVault={async () => null} onSettings={() => {}} />}
    <div className="workspace">
      <div className="workspace-empty" />
      <StatusBar workspace diskNotice={<OutlineDiskChangeChip change={recovery} busy={false}
        onChoose={choice => window.calls.push(choice)} />} />
    </div>
    <Toasts />
  </div>
}
createRoot(document.querySelector('#root')).render(<Fixture />)
` },
  bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic', write: false, outdir: 'out',
  loader: { '.svg': 'dataurl', '.woff2': 'dataurl' },
  define: { __TW_SECURITY_TEST__: 'false', 'import.meta.env.DEV': 'false' }
})

const browser = await launchEditorTestBrowser()
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } })
  page.setDefaultTimeout(5000)
  await page.route(/^https?:/, route => route.abort())
  await page.route('https://fixture.invalid/', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><div id="root"></div>'
  }))
  await page.goto('https://fixture.invalid/')
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css')).text })
  // Put the real examples button behind the whole notice regardless of platform font metrics.
  await page.addStyleTag({ content: '.vx-setup > button:last-child { position: fixed; right: 0; bottom: 25px; width: 390px; height: 180px; margin: 0; }' })
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text })
  const examples = page.getByRole('button', { name: /Open examples/ })
  await examples.waitFor()
  await page.waitForSelector('.workspace[inert]', { state: 'attached' })
  const calls = () => page.evaluate(() => window.calls)
  await page.evaluate(() => window.checkForUpdates())

  const note = page.locator('[data-update-note]')
  await note.waitFor({ state: 'attached' })
  assert.match(await note.textContent(), /TalkWeaver 0\.50\.1-alpha\.1 is available/)
  const under = await examples.boundingBox()
  const clickOverExamples = async (locator, fromRight) => {
    const box = await locator.boundingBox()
    assert.ok(box, 'the click target is rendered')
    const x = fromRight ? box.x + box.width - fromRight : box.x + box.width / 2
    const y = box.y + box.height / 2
    assert.ok(x > under.x && x < under.x + under.width && y > under.y && y < under.y + under.height,
      'the click overlaps Open examples')
    await page.mouse.click(x, y)
    assert.ok(!(await calls()).includes('examples'), 'the notice must intercept the click over Open examples')
  }

  await clickOverExamples(note.locator('.tw-update-note-title'))
  await clickOverExamples(note.locator('.tw-update-note-detail'))
  await clickOverExamples(note, 8)
  await clickOverExamples(note.locator('[data-update-notes]'))
  assert.deepEqual(await calls(), [['notes', '0.50.1-alpha.1']])
  await clickOverExamples(note.locator('[data-update-update]'))
  await note.getByText('Downloading TalkWeaver 0.50.1-alpha.1…').waitFor()
  assert.deepEqual(await calls(), [['notes', '0.50.1-alpha.1'], ['update', '0.50.1-alpha.1']])
  await clickOverExamples(note.getByLabel('Dismiss'))
  await note.waitFor({ state: 'detached' })
  const recovery = page.getByTestId('outline-disk-change-bar')
  await recovery.waitFor({ state: 'hidden' })
  assert.equal(await recovery.count(), 1, 'the recovery offer stays mounted for the covered talk')

  await page.evaluate(() => window.undoNotice())
  const undo = page.locator('.tw-toast-stack')
  await undo.waitFor()
  await clickOverExamples(undo.getByText('Slide deleted.'))
  await clickOverExamples(undo.getByRole('button', { name: 'Undo' }))
  assert.equal((await calls()).at(-1), 'undo')
  await undo.waitFor({ state: 'detached' })

  await examples.click()
  assert.equal((await calls()).at(-1), 'examples', 'Open examples responds after the notices close')
  await page.evaluate(() => window.toggleExplorer(false))
  await recovery.getByRole('button', { name: 'Restore my unsaved text' }).click()
  assert.equal((await calls()).at(-1), 'restore')
  assert.deepEqual(errors, [])
  console.log('PASS update notice shields Open examples, Update starts, notes open, and dismiss closes')
  console.log('PASS floating Undo shields Open examples and the recovery offer responds when its workspace is visible')
} finally {
  await browser.close()
}
