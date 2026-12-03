import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { existsSync, writeFileSync } from 'node:fs'
import fs, { mkdtemp, rm } from 'node:fs/promises'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from 'node:test'
import { mainSourceFileAt, readMainSource } from './lib/read-source.mjs'
import { createQuitSequence } from '../src/main/quit-sequence.ts'
import { createDirectoryWatchService } from '../src/main/directory-watch.ts'
import { createEditorJournal } from '../src/main/editor-journal.ts'
import { trackWrite, waitForWrites, writeQueuesBusy } from '../src/main/write-queues.ts'

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

async function settleQuit() {
  await nextTurn()
  await nextTurn()
}

function harness() {
  const trace = [], errors = []
  const app = new EventEmitter()
  let quits = 0, exits = 0, vetoWindow = false
  app.quit = () => {
    quits++
    for (const stage of ['before-quit', 'will-quit']) {
      if (stage === 'will-quit') {
        trace.push('windows')
        if (vetoWindow) {
          if (vetoWindow === 'cancel') sequence.cancel()
          return
        }
      }
      const event = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
      app.emit(stage, event)
      if (event.defaultPrevented) return
    }
    exits++
  }
  const sequence = createQuitSequence(app, (name, error) => errors.push([name, error]), () => () => sequence.cancel())
  function add(stage, name, run = () => { trace.push(name) }, timeoutMs = 0, when) {
    sequence.add({ stage, name, run, timeoutMs, when })
  }
  return { app, sequence, add, trace, errors, quits: () => quits, exits: () => exits,
    vetoWindow: value => { vetoWindow = value } }
}

test('synchronous steps run in stage order without reissuing quit', () => {
  const h = harness()
  h.add('will-quit', 'disk guard')
  h.add('before-quit', 'transcription')
  h.add('before-quit', 'inapplicable', undefined, 0, () => false)
  h.add('before-quit', 'scratchpad')
  h.add('will-quit', 'workers')
  h.app.quit()
  assert.deepEqual(h.trace, ['transcription', 'scratchpad', 'windows', 'disk guard', 'workers'])
  assert.equal(h.quits(), 1)
  assert.equal(h.exits(), 1)
})

test('export and the two write drains stay on their native sides of close with one retry per held stage', async () => {
  const h = harness()
  const exportDone = deferred(), settingsDone = deferred(), createsDone = deferred()
  h.add('before-quit', 'export', () => { h.trace.push('export'); return exportDone.promise }, 4000)
  h.add('will-quit', 'settings', () => { h.trace.push('settings'); return settingsDone.promise }, 3000)
  h.add('will-quit', 'creates', () => { h.trace.push('creates'); return createsDone.promise }, 5000)
  h.add('will-quit', 'workers')
  h.app.quit()
  assert.deepEqual(h.trace, ['export'])
  exportDone.resolve()
  await settleQuit()
  assert.deepEqual(h.trace, ['export', 'windows', 'settings'])
  assert.equal(h.quits(), 2)
  settingsDone.resolve()
  await settleQuit()
  assert.deepEqual(h.trace, ['export', 'windows', 'settings', 'creates'])
  assert.equal(h.quits(), 2)
  createsDone.resolve()
  await settleQuit()
  assert.deepEqual(h.trace, ['export', 'windows', 'settings', 'creates', 'workers', 'windows'])
  assert.equal(h.quits(), 3)
  assert.equal(h.exits(), 1)
})

test('a second quit request during a hold cannot close the windows or start a second export', async () => {
  const h = harness(), exportDone = deferred()
  h.add('before-quit', 'export', () => { h.trace.push('export'); return exportDone.promise }, 4000)
  h.app.quit()
  h.app.quit()
  assert.deepEqual(h.trace, ['export'])
  exportDone.resolve()
  await settleQuit()
  assert.deepEqual(h.trace, ['export', 'windows'])
  assert.equal(h.quits(), 3)
  assert.equal(h.exits(), 1)
})

test('throws, rejections and timeouts are logged and later steps still run in order', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const h = harness(), stuck = deferred()
  const failed = new Error('failed'), rejected = new Error('rejected')
  h.add('will-quit', 'throwing', () => { throw failed })
  h.add('will-quit', 'rejecting', () => Promise.reject(rejected), 1000)
  h.add('will-quit', 'stuck', () => stuck.promise, 50)
  h.add('will-quit', 'workers')
  h.app.quit()
  await settleQuit()
  t.mock.timers.tick(49)
  assert.equal(h.exits(), 0)
  t.mock.timers.tick(1)
  await settleQuit()
  assert.deepEqual(h.trace, ['windows', 'workers', 'windows'])
  assert.equal(h.exits(), 1)
  assert.deepEqual(h.errors.slice(0, 2), [['throwing', failed], ['rejecting', rejected]])
  assert.deepEqual(h.errors.map(([name]) => name), ['throwing', 'rejecting', 'stuck'])
  assert.match(h.errors[2][1].message, /50 ms/)
  stuck.resolve()
  await settleQuit()
  assert.equal(h.quits(), 2)
})

test('a window veto resets the stages, with no will-quit work left attached to an unrelated close', async () => {
  const h = harness()
  h.add('before-quit', 'export', () => { h.trace.push('export'); return Promise.resolve() }, 4000)
  h.add('will-quit', 'workers')
  h.vetoWindow('cancel')
  h.app.quit()
  await settleQuit()
  assert.deepEqual(h.trace, ['export', 'windows'])
  assert.equal(h.exits(), 0)
  h.app.emit('window-all-closed')
  await settleQuit()
  assert.deepEqual(h.trace, ['export', 'windows'])
  h.vetoWindow(false)
  h.app.quit()
  await settleQuit()
  assert.deepEqual(h.trace, ['export', 'windows', 'export', 'windows', 'workers'])
  assert.equal(h.exits(), 1)
})

test('a misconfigured synchronous step cannot hold quit or cause a retry loop', async () => {
  const h = harness()
  const unexpected = deferred()
  h.add('before-quit', 'misconfigured', () => unexpected.promise)
  h.add('before-quit', 'scratchpad')
  try {
    h.app.quit()
    assert.deepEqual(h.trace, ['scratchpad', 'windows'])
    assert.match(h.errors[0][1].message, /positive timeout/)
    unexpected.resolve()
    await settleQuit()
    assert.equal(h.quits(), 1)
    assert.equal(h.exits(), 1)
  } finally {
    // If the regression returns, stop its pending reissue so the failure can exit.
    h.sequence.cancel()
    unexpected.resolve()
  }
})

test('a frozen editor can finish saving then reissue quit without restarting the export wait', async () => {
  const h = harness(), exportDone = deferred()
  let transcriptionRunning = false
  h.add('before-quit', 'transcription', () => {
    if (transcriptionRunning) h.trace.push('stop new transcription')
    transcriptionRunning = false
  })
  h.add('before-quit', 'export', () => { h.trace.push('export'); return exportDone.promise }, 4000)
  h.add('will-quit', 'workers')
  h.vetoWindow(true)
  h.app.quit()
  transcriptionRunning = true
  exportDone.resolve()
  await settleQuit()
  assert.deepEqual(h.trace, ['export', 'stop new transcription', 'windows'])
  assert.equal(h.exits(), 0)
  h.vetoWindow(false)
  h.app.quit()
  assert.deepEqual(h.trace, ['export', 'stop new transcription', 'windows', 'windows', 'workers'])
  assert.equal(h.quits(), 3)
  assert.equal(h.exits(), 1)
})

test('an abandoned native restart still exits once will-quit has started closing its stores', async () => {
  const h = harness(), preferences = deferred()
  h.add('will-quit', 'settings', () => { h.trace.push('settings'); return preferences.promise }, 3000)
  h.add('will-quit', 'workers')
  h.app.quit()
  assert.deepEqual(h.trace, ['windows', 'settings'])
  h.sequence.cancel()
  preferences.resolve()
  await settleQuit()
  assert.deepEqual(h.trace, ['windows', 'settings', 'workers', 'windows'])
  assert.equal(h.quits(), 2)
  assert.equal(h.exits(), 1)
})

test('will-quit waits at most three seconds for a stuck editor journal write', async t => {
  const registration = readMainSource().match(/^quitSequence\.add\(\{\n  name: 'Flush editor recovery journal'.*?^\}\)/ms)?.[0]
  assert.ok(registration)
  const dir = await mkdtemp(join(tmpdir(), 'tw-quit-journal-'))
  const editorJournal = createEditorJournal(join(dir, 'journal'))
  const h = harness(), flushing = deferred(), release = deferred()
  Function('quitSequence', 'writeQueuesBusy', 'editorJournal', registration)(h.sequence, writeQueuesBusy, editorJournal)
  const open = fs.open
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await open(...args)
    const sync = handle.sync.bind(handle)
    t.mock.method(handle, 'sync', async () => { flushing.resolve(); await release.promise; await sync() })
    return handle
  })
  const saving = editorJournal.save({
    outlinePath: join(dir, 'talk-outline.md'), baseDiskHash: 'a'.repeat(64), appVersion: 'test',
  }, 'draft')
  try {
    await Promise.race([flushing.promise, saving.then(() => assert.fail('the write did not pause'))])
    t.mock.timers.enable({ apis: ['setTimeout'] })
    h.app.quit()
    t.mock.timers.tick(2999)
    assert.equal(h.exits(), 0, 'Quit holds the application while the journal is still flushing')
    t.mock.timers.tick(1)
    await settleQuit()
    assert.equal(h.exits(), 1)
    assert.match(h.errors[0][1].message, /Timed out after 3000 ms/)
  } finally {
    release.resolve()
    await saving
    await rm(dir, { recursive: true, force: true })
  }
})

test('quit flushes the recovery journal before waiting up to ten seconds for stalled outline history', async t => {
  const registrations = [...readMainSource().matchAll(/^quitSequence\.add\(\{\n  name: '(?:Flush editor recovery journal|Flush outline history)'.*?^\}\)/gms)]
  assert.equal(registrations.length, 2)
  const h = harness(), journalDone = deferred(), historyDone = deferred()
  const pending = [
    trackWrite('editor-journal', journalDone.promise),
    trackWrite('outline-history', historyDone.promise),
  ]
  const editorJournal = { flush: () => {
    h.trace.push('journal')
    return waitForWrites('editor-journal')
  } }
  const outlineHistory = { flush: () => {
    h.trace.push('history')
    return waitForWrites('outline-history')
  } }
  Function('quitSequence', 'writeQueuesBusy', 'editorJournal', 'outlineHistory', registrations.map(([entry]) => entry).join('\n'))(
    h.sequence, writeQueuesBusy, editorJournal, outlineHistory
  )
  h.add('will-quit', 'dispose')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    h.app.quit()
    assert.deepEqual(h.trace, ['windows', 'journal'])
    journalDone.resolve()
    await settleQuit()
    assert.deepEqual(h.trace, ['windows', 'journal', 'history'])
    t.mock.timers.tick(9999)
    assert.equal(h.exits(), 0)
    t.mock.timers.tick(1)
    await settleQuit()
    assert.equal(h.exits(), 1)
    assert.deepEqual(h.trace, ['windows', 'journal', 'history', 'dispose', 'windows'])
    assert.deepEqual(h.errors.map(([name, error]) => [name, error.message]),
      [['Flush outline history', 'Timed out after 10000 ms']])
  } finally {
    journalDone.resolve()
    historyDone.resolve()
    await Promise.all(pending)
  }
  await settleQuit()
  assert.equal(h.quits(), 2, 'late history completion cannot reissue quit')
})

test('settlement from a cancelled hold cannot continue work or reissue quit', async () => {
  const h = harness(), old = deferred(), current = deferred()
  let pending = old
  h.add('before-quit', 'export', () => pending.promise, 4000)
  h.add('before-quit', 'scratchpad')
  h.app.quit()
  h.sequence.cancel()
  pending = current
  h.app.quit()
  old.resolve()
  await settleQuit()
  assert.deepEqual(h.trace, [])
  assert.equal(h.quits(), 2)
  current.resolve()
  await settleQuit()
  assert.deepEqual(h.trace, ['scratchpad', 'scratchpad', 'windows'])
  assert.equal(h.quits(), 3)
  assert.equal(h.exits(), 1)
})

test('the main process registers exactly one listener per native quit stage, both in the sequence', () => {
  const source = readMainSource()
  const stages = [...source.matchAll(/\.\s*(?:on|once|addListener|prependListener|prependOnceListener)\s*\(\s*(['"\x60])(before-quit|will-quit)\1/g)]
  assert.deepEqual(stages.map(match => [match[2], mainSourceFileAt(match.index)]), [
    ['before-quit', 'src/main/quit-sequence.ts'],
    ['will-quit', 'src/main/quit-sequence.ts'],
  ])
})


test('unwatch returns immediately and drops late events without disturbing the other subscription', () => {
  const commands = []
  const child = Object.assign(new EventEmitter(), { postMessage: command => commands.push(command), kill() {} })
  const watcher = createDirectoryWatchService(() => child)
  const changes = []
  const first = watcher.watch('/first', {}, (...change) => changes.push(['first', ...change]))
  watcher.watch('/second', { recursive: true }, (...change) => changes.push(['second', ...change]))
  child.emit('message', { type: 'ready', id: 1 })
  first.close()
  first.close()
  child.emit('message', { type: 'change', id: 1, event: 'change', name: 'old.md' })
  child.emit('message', { type: 'change', id: 2, event: 'rename', name: 'current.md' })
  assert.deepEqual(commands, [
    { type: 'watch', id: 1, path: '/first', recursive: false },
    { type: 'watch', id: 2, path: '/second', recursive: true },
    { type: 'unwatch', id: 1 },
  ])
  assert.deepEqual(changes, [['first', 'rename', null], ['second', 'rename', 'current.md']])
})

test('watcher errors release the subscription and committed Quit kills the child once', () => {
  const errors = []
  let killed = 0
  const child = Object.assign(new EventEmitter(), { postMessage() {}, kill() { killed++ } })
  const watcher = createDirectoryWatchService(() => child)
  const first = watcher.watch('/missing', {}, () => assert.fail('a failed watch cannot report a change'))
  first.on('error', error => errors.push(error.message))
  child.emit('message', { type: 'error', id: 1, message: 'missing' })
  child.emit('message', { type: 'change', id: 1, event: 'rename', name: null })
  watcher.watch('/live', {}, () => assert.fail('Quit has discarded every callback'))
  watcher.stop()
  watcher.stop()
  child.emit('message', { type: 'change', id: 2, event: 'rename', name: null })
  assert.deepEqual(errors, ['missing'])
  assert.equal(killed, 1)
})


test('killing the directory watch worker reattaches only live watches and rechecks the gap', { timeout: 30000 }, async t => {
  const folder = await mkdtemp(join(tmpdir(), 'tw-watch-restart-'))
  const children = []
  const logs = []
  const changes = new EventEmitter()
  const waitForChange = event => once(changes, event, { signal: t.signal })
  const gapFile = join(folder, 'in-gap.md')
  const workerUrl = new URL('../src/main/directory-watch-worker.ts', import.meta.url).href
  const watcher = createDirectoryWatchService(() => {
    // Run the real worker in a killable OS process, with Node IPC as its Electron parentPort.
    const processHandle = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '-e', `
      process.parentPort = {
        on: (event, listener) => process.on(event, data => listener({ data })),
        postMessage: data => process.send(data)
      }
      import(process.argv[1]).catch(error => { throw error })
    `, workerUrl], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    const child = Object.assign(new EventEmitter(), {
      postMessage: command => processHandle.send(command),
      kill: () => processHandle.kill('SIGKILL')
    })
    processHandle.on('message', message => child.emit('message', message))
    processHandle.on('error', error => changes.emit('error', error))
    const exited = new Promise(resolve => processHandle.once('exit', (code, signal) => {
      child.emit('exit', code ?? 128 + constants.signals[signal])
      resolve()
    }))
    children.push({ child, exited })
    return child
  }, error => logs.push(error.message))
  try {
    const first = watcher.watch(folder, {}, () => changes.emit('closed'))
    watcher.watch(folder, { recursive: true }, (event, name) => {
      if (name === null) changes.emit('ready', existsSync(gapFile))
      else changes.emit('routed', event, name)
    })
    assert.deepEqual(await waitForChange('ready'), [false])
    const original = children[0]
    const restarted = waitForChange('ready')
    original.child.kill()
    await original.exited
    first.close()
    let closedCalls = 0
    changes.on('closed', () => closedCalls++)
    original.child.emit('message', { type: 'ready', id: 1 })
    original.child.emit('message', { type: 'ready', id: 2 })
    writeFileSync(gapFile, 'during the outage')
    assert.deepEqual(await restarted, [true], 'the replacement ready event discovers files written during the gap')
    assert.equal(children.length, 2)
    assert.equal(closedCalls, 0)
    assert.match(logs[0], /exited \(\d+\)/)
    // The replacement's native attachment is acknowledged above. Drive the same late
    // event through both child identities without depending on OS notification timing.
    const routed = []
    changes.on('routed', (...change) => routed.push(change))
    const reply = { type: 'change', id: 2, event: 'change', name: 'live.md' }
    original.child.emit('message', reply)
    children[1].child.emit('message', reply)
    assert.deepEqual(routed, [['change', 'live.md']])
  } finally {
    watcher.stop()
    await Promise.all(children.map(({ exited }) => exited))
    await rm(folder, { recursive: true, force: true })
  }
})

test('watcher restart has a bounded backoff and Quit cancels a pending restart', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const children = []
  const logs = []
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), { postMessage() {}, kill() { this.emit('exit', 1) } })
    children.push(child)
    return child
  }
  const watcher = createDirectoryWatchService(spawn, error => logs.push(error.message))
  const errors = []
  watcher.watch('/missing', {}, () => assert.fail('a dead worker cannot report a change'))
    .on('error', error => errors.push(error.message))
  for (const delay of [250, 1000, 4000]) {
    const count = children.length
    children.at(-1).kill()
    t.mock.timers.tick(delay - 1)
    assert.equal(children.length, count)
    t.mock.timers.tick(1)
    assert.equal(children.length, count + 1)
  }
  children.at(-1).kill()
  t.mock.timers.tick(60000)
  assert.equal(children.length, 4)
  assert.equal(logs.length, 4)
  assert.match(errors[0], /restart limit/)
  assert.throws(() => watcher.watch('/new', {}, () => {}), /restart limit/)
  watcher.stop()

  const quitting = createDirectoryWatchService(spawn, () => {})
  quitting.watch('/live', {}, () => {})
  children.at(-1).kill()
  quitting.stop()
  t.mock.timers.tick(60000)
  assert.equal(children.length, 5)
  assert.throws(() => quitting.watch('/new', {}, () => {}), /stopped/)
})
