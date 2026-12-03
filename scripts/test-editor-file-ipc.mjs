import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { writeFileSync } from 'node:fs'
import { testScratchDir } from './lib/test-scratch.mjs'
import { BACKUP_EXPORT_MEDIA_OPTIONS, prepareSource } from '../compiler/scripts/lib/08-source-adapters.mjs'
import { buildPerSlideProjections } from '../compiler/scripts/lib/10-projections.mjs'
import { compiledOutputFingerprint } from '../src/main/compiled-slides-match.ts'
import { planCompetingLayoutRepair } from '../src/shared/competing-layout-repair.ts'
import { registerTalkIpc } from '../src/main/talk-ipc.ts'
import { registerVaultIpc } from '../src/main/vault-ipc.ts'
import { readMainSource, readSource } from './lib/read-source.mjs'

const preload = readSource(new URL('../src/preload/index.ts', import.meta.url))
const main = readSource(new URL('../src/main/index.ts', import.meta.url))
const guarded = main.indexOf('applyMainFrameOnly(ipcMain)')
const ready = main.indexOf('app.whenReady().then(')
assert.ok(guarded >= 0 && ready > guarded)

function checkRegistration(namespace, registrar, register, requiredChannels = []) {
  const registrations = (source, pattern) => [...source.matchAll(pattern)]
    .filter((match) => match[2].startsWith(`${namespace}:`))
    .map((match) => `${match[1] === 'on' ? 'send' : match[1] === 'handle' ? 'invoke' : match[1]}:${match[2]}`)
  const expected = new Set(registrations(preload, /ipcRenderer\.(invoke|send)\(\s*['"`]([^'"`]+)['"`]/g))
  assert.ok(expected.size > 0, `the preload exposes ${namespace} commands`)

  const registered = []
  register({
    ipcMain: {
      handle: (channel) => registered.push(`invoke:${channel}`),
      on: (channel) => registered.push(`send:${channel}`),
    },
  })
  for (const channel of requiredChannels) {
    assert.ok(registered.includes(`invoke:${channel}`), `${channel} registers in ${namespace}-ipc.ts`)
  }
  const pattern = /\.(handle|on)\(\s*['"`]([^'"`]+)['"`]/g
  const modulePath = `src/main/${namespace}-ipc.ts`
  const module = readMainSource((code, path) => path === modulePath ? code : '')
  const outsideModule = readMainSource((code, path) => path === modulePath ? '' : code)
  assert.deepEqual(registered.sort(), registrations(module, pattern).sort(), 'all moved registrations are active')
  assert.deepEqual([...registered, ...registrations(outsideModule, pattern)].sort(), [...expected].sort(),
    'each preload command registers exactly once across main')
  assert.deepEqual(registrations(main, pattern), [], `index has no direct ${namespace} registrations`)
  const calls = [...main.matchAll(new RegExp(`^${registrar}\\(`, 'gm'))]
  assert.equal(calls.length, 1, 'main calls the registrar once')
  assert.ok(calls[0].index > guarded && calls[0].index < ready, 'registration is guarded and happens before app readiness')
  console.log(`${namespace} IPC: ${registered.length} moved, all ${expected.size} preload commands register exactly once`)
}

checkRegistration('vault', 'registerVaultIpc', registerVaultIpc)
checkRegistration('talk', 'registerTalkIpc', registerTalkIpc, [
  'talk:verify-layout-repair',
  'talk:outline-plan-slide-merge',
  'talk:outline-apply-slide-merge',
])


// Exercise the registered channels with real compiler output and a stand-in for the process boundary.
{
  const handlers = new Map()
  const listeners = new Map()
  const vault = testScratchDir(join(tmpdir(), 'tw-doctor-ipc-'))
  const outlinePath = join(vault, 'fixture-outline.md')
  const sender = Object.assign(new EventEmitter(), { id: 9 })
  const event = { sender }
  const open = new Map([[sender.id, { outlinePath }]])
  const fingerprints = []
  const writes = []
  const original = [
    '---', 'outline_version: 2', 'title: Fixture', 'auto_title_slide: false', 'auto_thanks_slide: false', '---', '',
    '### Points {list}', '', '{id=points}{equation=pills}{role=section-title}', '', '- One', '- Two', ''
  ].join('\n')
  writeFileSync(outlinePath, original)
  let intercept
  registerTalkIpc({
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => listeners.set(channel, fn) },
    editorWindows: open,
    outlineRefused: path => path === outlinePath ? null : 'outside',
    fingerprintDoctorCompile: async (path, text, signal) => {
      fingerprints.push({ text, signal })
      if (intercept) return intercept(signal)
      const model = await prepareSource(path, text, 'fixture', undefined, undefined, {
        ...BACKUP_EXPORT_MEDIA_OPTIONS, allowedAssetRoots: [vault]
      })
      return compiledOutputFingerprint(model, buildPerSlideProjections(model, 'fixture'))
    },
    editorRevisions: { writeStarted: () => () => {} },
    captureEditorSaveRecovery: () => undefined,
    updateTestSaveDelay: async () => {},
    lastSaveFailed: new Set(),
    writeOutlineFromEditor: async (...args) => { writes.push(args.slice(1, 7)); return { ok: true } }
  })
  const invoke = (channel, ...args) => handlers.get(channel)?.(event, ...args)
  const found = await invoke('talk:scan-no-effect-tags', outlinePath, original, '1')
  assert.deepEqual(found?.map(finding => finding.token), ['equation=pills', 'role=section-title'])
  const finding = found[0]
  const target = { headingLine: finding.headingLine, kind: finding.kind, token: { line: finding.line, column: finding.column } }
  const plan = planCompetingLayoutRepair(original, target.headingLine, target.kind, target.token)
  assert.equal(plan.ok, true)
  assert.equal(fingerprints[1].text, plan.text, 'scan checks the exact normalised repair')
  assert.equal(await invoke('talk:verify-layout-repair', outlinePath, original, plan.text, target), true)
  const measured = fingerprints.length
  assert.equal(await invoke('talk:verify-layout-repair', outlinePath, original, plan.text, { ...target, token: { ...target.token, column: 0 } }), null)
  assert.equal(await invoke('talk:verify-layout-repair', outlinePath, original, plan.text, { ...target, token: { ...target.token, column: found[1].column } }), false)
  assert.equal(fingerprints.length, measured, 'bad positions are refused before using the compiler')
  assert.deepEqual(await invoke('talk:write-outline', outlinePath, plan.text, { layoutRepair: { ...target, before: original } }), { ok: true })
  assert.deepEqual(writes[0].at(-1), { ...target, before: original })
  assert.equal((await invoke('talk:write-outline', outlinePath, plan.text, {
    layoutRepair: { ...target, before: original, token: { ...target.token, column: 0 } }
  })).ok, false)
  assert.equal(writes.length, 1)

  let started
  intercept = signal => new Promise(resolve => {
    started = signal
    signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  const old = invoke('talk:scan-no-effect-tags', outlinePath, original, '2')
  assert.equal(started.aborted, false)
  intercept = async () => null
  await invoke('talk:scan-no-effect-tags', outlinePath, original + '\n', '3')
  assert.equal(started.aborted, true, 'a newer editor revision cancels its earlier compile')
  assert.deepEqual(await old, [])
  intercept = signal => new Promise(resolve => {
    started = signal
    signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  const closed = invoke('talk:scan-no-effect-tags', outlinePath, original, '4')
  listeners.get('talk:cancel-no-effect-tags')(event, '3')
  assert.equal(started.aborted, false, 'a late cancellation cannot stop a newer scan')
  listeners.get('talk:cancel-no-effect-tags')(event, '4')
  assert.deepEqual(await closed, [])
  assert.equal(started.aborted, true)
  open.clear()
  assert.deepEqual(await invoke('talk:scan-no-effect-tags', outlinePath, original, '5'), [])
  assert.equal(await invoke('talk:verify-layout-repair', outlinePath, original, plan.text, target), null)
  console.log('layout Doctor IPC: token-scoped verify and save, normalised scan and cancellation')
}

{
  const handlers = new Map()
  const outline = '/example/talk-outline.md'
  const sender = { id: 7 }
  const requests = []
  registerTalkIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {} },
    editorWindows: new Map([[sender.id, { outlinePath: outline }]]),
    outlineRefused: () => null,
    prepareTalk: async () => ({
      model: { fullHtml: '<html><head></head><body><iframe data-embed-url="https://example.com/"></iframe><section data-embed-doc="private-widget"></section></body></html>' },
      rows: [{ slide_id: 'sample', render_hash: 'render-1', content_hash: 'content-1', triggers: { layout: 'statement' } }],
      slug: 'talk',
    }),
    thumbnailDocumentId: (_html, key) => key,
    talkThumbCacheDir: () => '/example/thumbs',
    vaultIdOf: () => 'test',
    renderThumbnails: async request => { requests.push(request); return {} },
  })
  const thumbnail = handlers.get('talk:selected-thumbnail')
  await thumbnail({ sender }, outline, '### Synthetic title', 'sample', true)
  assert.equal(requests.length, 1)
  assert.match(requests[0].fullHtml, /Web page preview unavailable/)
  assert.doesNotMatch(requests[0].fullHtml, /https:\/\/example\.com|private-widget/)
  assert.match(requests[0].markedAuthoringKey, /^[0-9a-f]{64}$/, 'the prepared document bypasses remote artwork capture')
  await thumbnail({ sender }, '/example/another-outline.md', '### Synthetic title', 'sample', true)
  assert.equal(requests.length, 1, 'automatic thumbnail requests are scoped to the open talk')
  console.log('Scratchpad preview: automatic pictures use local pixels and embed posters')
}
