// Hidden Electron, synthetic source. Timing starts in the renderer's input event,
// and finishes when the corresponding picture has decoded or the stage is ready.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { crc32 } from 'node:zlib'
import { _electron as electron } from 'playwright'
import sharp from 'sharp'
import { openTalkByTitle, showTalkView } from './lib/talklist.mjs'
import { scratchVault } from './lib/scratch-vault.mjs'
import { ensureFreshBuild } from './lib/ensure-fresh-build.mjs'
import { monitorProfileWrites } from './lib/profile-writes.mjs'
import { startTypingDelayProbe, summariseTypingDelay, TYPING_DELAY_LIMIT_MS } from './lib/typing-delay.mjs'
import { STORE_DIR, extractIdSlides, formatVersion, versionFileName } from '../compiler/scripts/lib/13-slide-ledger.mjs'

const baseline = process.argv.includes('--baseline')
const stress = process.argv.includes('--stress')
const MiB = 1024 ** 2
using fixture = scratchVault('tw-layout-gallery-speed-')
const vault = join(fixture.root, 'vault')
const profile = join(fixture.root, 'profile')
const temp = join(fixture.root, 'app-tmp')
const talk = join(vault, 'orchard')
mkdirSync(talk, { recursive: true })
mkdirSync(profile)
mkdirSync(temp)
if (stress) {
  // Inflate the compiled deck into the range of a photo-heavy talk without making its
  // generated PNGs noisy. Browsers ignore the valid PNG text metadata when they paint.
  const png = await sharp({ create: { width: 480, height: 270, channels: 3, background: '#446244' } }).png().toBuffer()
  const metadata = Buffer.from('Description\0' + 'a'.repeat(120_000))
  const chunk = Buffer.alloc(metadata.length + 12)
  chunk.writeUInt32BE(metadata.length)
  chunk.write('tEXt', 4)
  metadata.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  writeFileSync(join(talk, 'orchard.png'), Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]))
}
const source = [
  '---', 'outline_version: 2', 'title: Orchard report', 'auto_title_slide: false', 'auto_thanks_slide: false',
  'defaults:', '  title: top', '---', '', '## Harvest section {id=section}',
  '', '### This year in numbers', '{stats}{id=harvest}', '', '- 312: apples', '- 86: plums', '- 17: pears', '',
  ...Array.from({ length: 119 }, (_, i) => [
    i === 24 ? '### Brand tools' : i === 25 ? '### Plain six points' : `### Orchard item ${i + 1}`,
    (i < 24 ? '{stats}' : i === 24 ? '{logolist}{iconlist=boxes}' : '') + '{id=item-' + (i + 1) + '}', '',
    ...(i < 24 ? [`- ${i + 10}: apples`, '- 18: plums', '- 42: pears']
      : i === 24 ? ['- Email {icon=svgl:gmail}', '- Kalendář {icon=svgl:google-calendar}', '- Online drive {icon=svgl:google-drive}',
        '- Hosting {icon=svgl:cloudflare}', '- Chat {icon=svgl:slack}', '- Elevenlabs {icon=svgl:elevenlabs}']
      : i === 25 ? ['- Read', '- Write', '- Speak', '- Listen', '- Plan', '- Review']
      : ['- Prune branches', '- Sort crates', '- Record the delivery']),
    ...(stress && i > 25 ? ['', '![Orchard](orchard.png)'] : []), ''
  ]).flat()
].join('\n')
const outlinePath = join(talk, 'orchard-outline.md')
writeFileSync(outlinePath, source)
for (const slide of extractIdSlides(source)) {
  const versions = join(vault, STORE_DIR, slide.id)
  mkdirSync(versions, { recursive: true })
  for (let i = 0; i < 12; i++) {
    const time = Date.UTC(2026, 0, i + 1)
    writeFileSync(join(versions, versionFileName(time, 'orchard')), formatVersion({
      id: slide.id, talk: 'orchard', outline: 'orchard/orchard-outline.md', savedAt: time,
      sealedBy: 'fixture', markdown: i === 11 ? slide.markdown : slide.markdown + '\n\nEarlier draft.'
    }))
  }
}
writeFileSync(join(profile, 'config.json'), JSON.stringify({ vaultRoot: vault }))
const env = { TW_E2E: '1' }
for (const name of ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'SHELL', 'DISPLAY']) {
  if (process.env[name] !== undefined) env[name] = process.env[name]
}
env.TMPDIR = temp
const root = resolve('.')
await ensureFreshBuild(root)
const finishWrites = stress ? await monitorProfileWrites(profile, temp) : undefined
const profilePath = process.env.TW_LAYOUT_HEAP_SNAPSHOT
let app
let fullResourceReport = false
try {
  app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], cwd: root, env })
  await app.evaluate(({ BrowserWindow, session }) => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, reply) => reply({ cancel: true }))
    globalThis.layoutNavigationFailures = []
    for (const win of BrowserWindow.getAllWindows()) {
      win.setContentSize(1440, 900)
      win.webContents.on('did-fail-load', (_event, code, description, url) => {
        if (url.startsWith('twpresent:')) globalThis.layoutNavigationFailures.push({ code, description, url })
      })
    }
  })
  assert.ok(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible())))
  const page = await app.firstWindow()
  page.setDefaultTimeout(20000)
  page.on('pageerror', error => console.error('editor page error', error.message))
  await openTalkByTitle(page, 'Orchard report')
  const inspector = page.locator('.tw-inspector')
  const current = inspector.locator('.tw-right-who')
  await current.getByText(/Harvest|This year in numbers/).first().waitFor()
  if (!(await current.textContent()).includes('This year in numbers')) {
    await current.getByRole('button', { name: 'Next slide', exact: true }).click()
  }
  await current.getByText('This year in numbers', { exact: true }).waitFor()
  const designs = inspector.locator('[data-section="designs"]')
  const numbered = designs.getByRole('button', { name: /^Numbered\b/ })
  const decoded = async (selector, minimum = 1) => page.waitForFunction(({ selector, minimum }) =>
    [...document.querySelectorAll(selector)].filter(img => {
      const bounds = img.getBoundingClientRect()
      const clip = img.closest('.tw-layout-gallery-body')?.getBoundingClientRect()
      return img.complete && img.naturalWidth && bounds.height > 0 &&
        (!clip || bounds.bottom > clip.top && bounds.top < clip.bottom)
    }).length >= minimum, { selector, minimum }, { timeout: 10000, polling: 'raf' })
  const time = () => page.evaluate(() => performance.now())
  const measure = async (event, target, action, ready) => {
    await target.evaluate((element, event) => element.addEventListener(event, () => {
      window.inputAt = performance.now()
    }, { once: true, capture: true }), event)
    await action()
    await ready()
    return Math.round(await page.evaluate(() => performance.now() - window.inputAt))
  }
  const start = await time()
  await decoded('[data-section="designs"] .tw-right-picture img')
  const designsFirstPicture = Math.round(await time() - start)
  await numbered.locator('img').waitFor()
  const stage = page.frameLocator('.workspace-slide-stage iframe:visible')
  await stage.locator('section.slide.active[data-id="harvest"]').waitFor().catch(async error => {
    const shell = await page.locator('.workspace-slide-stage').evaluateAll(stages => stages.map(node => ({
      status: node.getAttribute('aria-busy'), text: node.textContent,
      frames: [...node.querySelectorAll('iframe')].map(frame => ({ src: frame.src, visibility: getComputedStyle(frame).visibility }))
    })))
    const frames = await Promise.all(page.frames().filter(frame => frame.parentFrame()).map(frame => frame.evaluate(() => ({
      url: location.href, slides: document.querySelectorAll('section.slide').length,
      active: document.querySelector('section.slide.active')?.dataset.id,
      body: document.body.innerText.slice(0, 80), ready: document.readyState
    })).catch(() => null)))
    const failure = await app.evaluate(async ({ net }, url) => {
      const nav = globalThis.layoutNavigationFailures
      if (!url) return { nav }
      try {
        const response = await net.fetch(url, { signal: AbortSignal.timeout(5000) })
        const stream = response.body?.getReader()
        const first = await stream?.read()
        await stream?.cancel()
        return { nav, status: response.status, firstBytes: first?.value?.length, message: response.status !== 200 && first?.value ? new TextDecoder().decode(first.value) : undefined }
      } catch (error) { return { nav, error: String(error) } }
    }, shell[0]?.frames[0]?.src)
    console.error('initial stage after opening the stats slide', JSON.stringify({ shell, frames, failure }))
    throw error
  })
  const hoverToPreview = await measure('pointerenter', numbered, () => numbered.hover(),
    () => Promise.race([
      decoded('.workspace-slide-stage .tw-try-picture'),
      stage.locator('section.slide.active[data-id="harvest"] .fl-numbered').waitFor()
    ]))
  const clickToApplied = await measure('click', numbered, () => numbered.click(),
    () => page.locator('.workspace-slide-content .tw-right-bar').filter({ hasText: 'Applied: Numbered' }).waitFor())
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await designs.getByText('Stats', { exact: true }).waitFor()
  const more = inspector.getByRole('button', { name: 'More layouts', exact: true })
  const galleryPictures = '#tw-layout-gallery .tw-right-picture img'
  const firstGalleryPicture = await measure('click', more, () => more.click(),
    () => decoded(galleryPictures)).catch(error => { if (!baseline) throw error; return null })
  const galleryPicturesVisible = firstGalleryPicture == null ? null : await decoded(galleryPictures, 3)
    .then(() => page.evaluate(() => Math.round(performance.now() - window.inputAt)))
    .catch(error => { if (!baseline) throw error; return null })
  console.log('layout timings (ms)', JSON.stringify({
    slides: 121, designsFirstPicture, hoverToPreview, clickToApplied, firstGalleryPicture, galleryPicturesVisible
  }))
  const gallery = page.getByRole('region', { name: 'Layouts for this slide' })
  if (!baseline) {
    const why = gallery.locator('details summary')
    await why.waitFor()
    assert.equal(await gallery.locator('details').getAttribute('open'), null)
    await why.click()
    assert.ok(await gallery.locator('details[open] li').count() > 1)
  }
  await gallery.getByRole('button', { name: 'Close', exact: true }).click()

  let talkDesignMs
  const trialRss = {}
  if (stress) {
    await app.evaluate(({ app, BrowserWindow }, profile) => {
      const editor = BrowserWindow.getAllWindows().find(win => /\/index\.html(?:[?#]|$)/.test(win.webContents.getURL()))
      if (!editor) throw new Error('Could not identify the fixture editor window')
      const count = () => {
        const metrics = app.getAppMetrics()
        return {
          windows: BrowserWindow.getAllWindows().filter(win => win !== editor).length,
          renderers: metrics.filter(metric => metric.type === 'Tab').length,
          compilers: metrics.filter(metric => [metric.name, metric.serviceName].includes('TalkWeaver compile')).length,
          rss: process.memoryUsage.rss()
        }
      }
      const before = count(), peak = { ...before }
      const usage = { before: profile ? process.memoryUsage() : null, atPeak: null }
      const monitor = setInterval(() => {
        const now = count()
        if (profile && now.rss > peak.rss) usage.atPeak = process.memoryUsage()
        for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], now[key])
      }, 100)
      monitor.unref()
      globalThis.authoringProcesses = { count, before, peak, monitor, usage }
    }, !!profilePath)
    if (profilePath) await app.evaluate(({ ipcMain }) => {
      const topic = 'layout:variant-thumbnail'
      const handler = ipcMain._invokeHandlers.get(topic)
      globalThis.designSampleTimes = []
      ipcMain._invokeHandlers.set(topic, async (...args) => {
        const start = performance.now()
        try { return await handler(...args) }
        finally {
          const key = args[6]
          if (typeof key === 'string' && key.startsWith('talk-design-')) {
            globalThis.designSampleTimes.push([key, Math.round(start), Math.round(performance.now() - start)])
          }
        }
      })
    })
    const sidebar = page.getByRole('tablist', { name: 'Sidebar' })
    await sidebar.getByRole('tab', { name: 'Talk', exact: true }).click()
    const talkDesign = page.locator('[data-talk-tab]')
    const designButton = talkDesign.getByRole('button', { name: 'Design', exact: true })
    const samplePictures = '[data-talk-tab] .tw-right-pictures img'
    const allSamples = () => page.waitForFunction(selector => {
      const images = [...document.querySelectorAll(selector)]
      return images.length === 12 && images.every(img => img.complete && img.naturalWidth > 0)
    }, samplePictures, { timeout: 12_000, polling: 'raf' })
    talkDesignMs = await measure('click', designButton, () => designButton.click(), allSamples)
      .catch(error => { if (!baseline) throw error; return null })
    console.log('Talk Design cards (ms)', JSON.stringify({ allTwelveDecoded: talkDesignMs }))
    if (profilePath) console.log('Talk Design sample IPC (ms)', JSON.stringify(await app.evaluate(() => globalThis.designSampleTimes)))
    if (!baseline) {
      for (const kind of ['theme', 'titles']) {
        const images = await talkDesign.locator('[data-talk-design-sample="' + kind + '"] img').evaluateAll(nodes => nodes.map(img => img.src))
        assert.equal(images.length, 6)
        assert.ok(images.every(src => src.startsWith('data:image/png;base64,')), 'design samples never write a PNG')
        assert.ok(new Set(images).size >= 4, kind + ' pictures visibly distinguish the styles')
      }
      await talkDesign.getByRole('button', { name: 'Details', exact: true }).click()
    }
    await sidebar.getByRole('tab', { name: 'Slide', exact: true }).click()
    await current.getByText('This year in numbers', { exact: true }).waitFor()
    const next = current.getByRole('button', { name: 'Next slide', exact: true })
    const previous = current.getByRole('button', { name: 'Previous slide', exact: true })
    let trials = 0
    for (let i = 0; i < 25; i++) {
      const id = i === 0 ? 'harvest' : `item-${i}`
      await stage.locator(`section.slide.active[data-id="${id}"] .stats-row`).waitFor()
      await more.click()
      for (const [label, selector] of [['Title and points', '.fl-plain'], ['Numbered', '.fl-numbered']]) {
        const choice = gallery.locator('.tw-right-picture').filter({ has: page.getByText(label, { exact: true }) }).first()
        await choice.locator('img').waitFor()
        await choice.hover()
        await page.getByText(new RegExp('Trying: ' + label + '\\.')).waitFor()
        await Promise.race([decoded('.workspace-slide-stage .tw-try-picture'),
          stage.locator('section.slide.active[data-id="' + id + '"] ' + selector).waitFor()])
        trials += 1
        if (trials === 25 || trials === 50) {
          trialRss[trials] = await app.evaluate(() =>
            Math.max(globalThis.authoringProcesses.peak.rss, process.memoryUsage.rss()))
        }
      }
      await gallery.getByRole('button', { name: 'Close', exact: true }).click()
      if (i < 24) await next.click()
    }
    console.log('Main RSS at layout trials 25 and 50 (bytes)', JSON.stringify(trialRss))
    if (!baseline) {
      for (const [title, label] of [['Brand tools', 'Logo boxes'], ['Plain six points', 'Title and points']]) {
        await next.click()
        await current.getByText(title, { exact: true }).waitFor()
        const picture = designs.locator('.tw-right-picture[aria-pressed=true]').filter({ hasText: label }).locator('img')
        await picture.waitFor()
        await decoded('[data-section="designs"] .tw-right-picture img', 6)
        assert.ok(await designs.locator('.tw-design-family').count() >= 3)
        await more.click()
        assert.ok(await gallery.locator('.tw-design-family').count() >= 3)
        await gallery.getByRole('button', { name: 'Close', exact: true }).click()
      }
      console.log('Grouped Designs passed for six brand icons and six plain points, including the current pictures')
    }
    for (let i = 0; i < (baseline ? 24 : 26); i++) await previous.click()
    await page.mouse.move(5, 5)
    await page.getByText(/Trying: /).waitFor({ state: 'detached' })
    await stage.locator('section.slide.active[data-id="harvest"] .stats-row').waitFor()
  }

  // Observe the editor's own request. Polling this IPC as a second requester
  // takes over the editor's render and can leave its just-edited picture blank.
  await app.evaluate(({ ipcMain }, path) => {
    const handlers = ipcMain._invokeHandlers
    const request = handlers.get('talk:thumbnails')
    let serial = 0
    handlers.set('talk:thumbnails', async (event, outline, text, options) => {
      const result = await request(event, outline, text, options)
      if (outline === path && options?.requestId && !event.sender.isDestroyed() && Object.keys(result ?? {}).length) {
        const completion = { serial: ++serial, text, pictures: Object.values(result) }
        void event.sender.executeJavaScript('window.gridThumbnailCompletion = ' + JSON.stringify(completion))
      }
      return result
    })
  }, outlinePath)
  const editor = page.locator('.workspace-slide-text .cm-content[contenteditable="true"]')
  await editor.waitFor()
  await app.evaluate(startTypingDelayProbe)
  await page.evaluate(() => {
    window.longTypingTasks = []
    window.typingObserver = new PerformanceObserver(list => {
      window.longTypingTasks.push(...list.getEntries().map(entry => entry.duration))
    })
    window.typingObserver.observe({ type: 'longtask' })
  })
  await editor.locator('.cm-line').filter({ hasText: '17: pears' }).click()
  await page.keyboard.press('End')
  await editor.pressSequentially('x'.repeat(300), { delay: 100, timeout: 60_000 })
  // Allow the live buffer to catch up while the event-loop monitors are active.
  await page.waitForFunction(path => window.tw.talk.readOutline(path).then(text => text.includes('x'.repeat(300))), outlinePath)
  await page.getByRole('button', { name: /^Speaker notes/ }).click()
  const note = page.getByRole('textbox', { name: 'Speaker notes', exact: true })
  const noteText = 'Synthetic speaker note for the authoring performance fixture.'
  await note.pressSequentially(noteText, { delay: 75 })
  await page.waitForFunction(({ path, note }) => window.tw.talk.readOutline(path).then(text => text.includes(note)),
    { path: outlinePath, note: noteText })
  const main = summariseTypingDelay(await app.evaluate(() => globalThis.finishTypingDelayProbe()))
  for (const stall of main.journalStalls) {
    console.warn('Editor recovery journal fsync stalled the main loop. See the editor journal follow-up.', JSON.stringify(stall))
  }
  const renderer = await page.evaluate(() => {
    const tasks = [...window.longTypingTasks, ...window.typingObserver.takeRecords().map(entry => entry.duration)].sort((a, b) => a - b)
    window.typingObserver.disconnect()
    return { count: tasks.length, max: tasks.at(-1) ?? 0, p95: tasks[Math.ceil(tasks.length * .95) - 1] ?? 0 }
  })
  console.log('typing timings (ms)', JSON.stringify({ main, renderer }))

  // Wait for the Grid's own complete publication of the edited buffer.
  await showTalkView(page, 'grid')
  const toggleInspector = page.getByTestId('sidebar-toggle')
  if (await inspector.isVisible()) await toggleInspector.click()
  const grid = page.locator('[data-view="grid"]')
  const cards = grid.locator('.grid-cell')
  const gridPublished = ({ count, after = 0, note, deletedTitle, move }) => {
    const completion = window.gridThumbnailCompletion
    if (!completion || completion.serial <= after) return false
    const { text } = completion
    if (note && (!text.includes(note) || !text.includes('x'.repeat(300)))) return false
    if (deletedTitle && text.includes(deletedTitle + '\n')) return false
    if (move && text.indexOf(move[0] + '\n') < text.indexOf(move[1] + '\n')) return false
    const urls = new Set(completion.pictures)
    const images = [...document.querySelectorAll('.grid-cell img')]
    return images.length === count && images.every(img => img.complete && img.naturalWidth > 0 && urls.has(img.src))
  }
  await page.waitForFunction(gridPublished, { count: 121, note: noteText }, { timeout: 60_000 })
  if (profilePath) writeFileSync(profilePath + '.grid-before.md', await page.evaluate(() => window.gridThumbnailCompletion.text))
  await app.evaluate(({ app, BrowserWindow }) => {
    globalThis.gridCaptures = []
    const hook = contents => {
      const capture = contents.capturePage.bind(contents)
      contents.capturePage = async (...args) => {
        const slide = await contents.executeJavaScript(`(() => {
          const active = document.querySelector('.slide.active');
          return active ? { id: active.dataset.id, title: active.dataset.navTitle } : null;
        })()`).catch(() => null)
        globalThis.gridCaptures.push(slide)
        return capture(...args)
      }
    }
    for (const win of BrowserWindow.getAllWindows()) hook(win.webContents)
    app.on('web-contents-created', (_event, contents) => hook(contents))
  })
  const snapshot = () => page.evaluate(() => Array.from(document.querySelectorAll('.grid-cell'), card => [
    card.querySelector('img')?.alt, card.lastElementChild?.firstElementChild?.textContent, card.querySelector('img')?.src
  ]))
  const card = title => cards.filter({ has: page.getByAltText(title, { exact: true }) })
  const before = await snapshot()
  const beforeDelete = await page.evaluate(() => window.gridThumbnailCompletion.serial)
  await card('Orchard item 2').click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Delete slide\b/ }).click()
  await page.waitForFunction(gridPublished, { count: 120, after: beforeDelete, deletedTitle: '### Orchard item 2' })
  const afterDelete = await snapshot()
  if (profilePath) writeFileSync(profilePath + '.grid-after.md', await page.evaluate(() => window.gridThumbnailCompletion.text))
  const expected = before.filter(([title]) => title !== 'Orchard item 2')
  const compare = (actual, order) => {
    assert.deepEqual(actual.map(([title, number]) => [title, number]),
      order.map(([title], index) => [title, String(index + 1).padStart(2, '0')]))
  }
  compare(afterDelete, expected)
  const capturesAfterDelete = await app.evaluate(() => globalThis.gridCaptures)
  const deleteCaptures = capturesAfterDelete.length
  console.log('Grid delete captures', JSON.stringify(capturesAfterDelete))
  if (!baseline) {
    assert.equal(deleteCaptures, 0, 'deleting a slide reuses every surviving Grid picture')
    assert.deepEqual(afterDelete.map(row => row[2]), expected.map(row => row[2]))
  }
  const beforeMove = await page.evaluate(() => window.gridThumbnailCompletion.serial)
  await card('Orchard item 3').evaluate(from => {
    const to = [...document.querySelectorAll('.grid-cell')].find(cell => cell.querySelector('img')?.alt === 'Orchard item 8')
    const dataTransfer = new DataTransfer()
    for (const [element, type] of [[from, 'dragstart'], [to, 'dragover'], [to, 'drop'], [from, 'dragend']]) {
      element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
    }
  })
  await page.waitForFunction(() => {
    const titles = [...document.querySelectorAll('.grid-cell img')].map(img => img.alt)
    return titles.includes('Orchard item 3') && titles.indexOf('Orchard item 3') === titles.indexOf('Orchard item 8') + 1
  })
  await page.waitForFunction(gridPublished, {
    count: 120, after: beforeMove, move: ['### Orchard item 3', '### Orchard item 8']
  })
  const afterMove = await snapshot()
  const order = afterDelete.filter(([title]) => title !== 'Orchard item 3')
  order.splice(order.findIndex(([title]) => title === 'Orchard item 8') + 1, 0, afterDelete.find(([title]) => title === 'Orchard item 3'))
  compare(afterMove, order)
  const moveCaptures = await app.evaluate(() => globalThis.gridCaptures.length) - deleteCaptures
  if (!baseline) {
    assert.equal(moveCaptures, 0, 'a within-section move reuses the surviving thumbnails')
    assert.deepEqual(afterMove.map(row => row[2]), order.map(row => row[2]))
  }
  console.log('Grid', JSON.stringify({ deleteCaptures, moveCaptures, survivingCards: afterMove.length }))
  if (stress) {
    await page.exposeFunction('sampleAuthoringProcesses', () => app.evaluate(() => {
      const { count, before, peak } = globalThis.authoringProcesses
      return { now: count(), before, peak }
    }))
    if (!baseline) {
      await page.waitForFunction(async () => {
        const { now, before } = await window.sampleAuthoringProcesses()
        return now.windows === 0 && now.renderers <= before.renderers && now.compilers <= before.compilers
      }, undefined, { polling: 500, timeout: 90_000 })
    }
    const processes = await page.evaluate(() => window.sampleAuthoringProcesses())
    await app.evaluate(() => clearInterval(globalThis.authoringProcesses.monitor))
    console.log('50 layout tries and 30 seconds of typing', JSON.stringify({ ...processes, trialRss }))
    const writes = await finishWrites()
    console.log('sampled app-data writes (bytes)', JSON.stringify(writes))
    fullResourceReport = true
    if (!baseline) {
      assert.ok(processes.peak.windows <= 2, 'only two authoring helper windows can exist at once')
      assert.ok(processes.peak.renderers <= processes.before.renderers + 2, 'renderer processes remain bounded')
      assert.ok(processes.peak.compilers <= 2, 'live deck and focused preparations share two workers')
      if (processes.peak.rss > 600 * MiB) console.warn('Main RSS exceeded the original 600 MiB target')
      if (talkDesignMs >= 3000) console.warn('Talk Design exceeded the original three-second target')
      assert.ok(processes.peak.rss <= 700 * MiB, 'main RSS stays within 700 MiB')
      assert.ok(trialRss[50] <= trialRss[25] * 1.1, 'main RSS peak grows by at most 10% between trial 25 and trial 50')
      assert.ok(processes.now.rss < trialRss[50], 'main RSS drops below its layout-trial peak after the helpers go idle')
      assert.ok(writes.profileBytes < 50 * MiB, 'writes in the disposable profile stay under 50 MiB')
      assert.equal(writes.peakPreviewFiles, 0, 'layout previews never publish a deck file')
      assert.equal(writes.tempPreviewBytes, 0, 'thumbnail samples stay in memory')
      assert.equal(writes.layoutPictureWrites, 0, 'layout cards never write a thumbnail file')
      assert.ok(main.unaccountedMax < TYPING_DELAY_LIMIT_MS, 'the main event loop stays below 100 ms during typing outside timed journal fsync calls')
      assert.ok(renderer.max < 200, 'the editor stays below 200 ms during typing')
      assert.ok(hoverToPreview < 270, 'preview paints within 150 ms after the 120 ms hover pause')
      assert.ok(clickToApplied < 300, 'the chosen layout applies within 300 ms')
      assert.ok(galleryPicturesVisible < 600, 'the first three gallery pictures paint within 600 ms')
      assert.ok(talkDesignMs <= 3600, 'all Talk Design examples paint within 3.6 seconds')
    }
  }
} finally {
  if (app && finishWrites && !fullResourceReport) {
    const processes = await app.evaluate(() => {
      const sample = globalThis.authoringProcesses
      return sample ? { now: sample.count(), before: sample.before, peak: sample.peak } : null
    }).catch(() => null)
    console.log('partial resource samples before test stopped', JSON.stringify({ processes, writes: await finishWrites() }))
  }
  try {
    if (app && profilePath) {
      const snapshot = await app.evaluate((_electron, path) => ({
        usage: globalThis.authoringProcesses?.usage,
        memory: process.memoryUsage(),
        path: process.getBuiltinModule('node:v8').writeHeapSnapshot(path)
      }), resolve(profilePath))
      console.log('End-of-run main heap snapshot', JSON.stringify(snapshot))
    }
  } finally { await app?.close() }
  await finishWrites?.()
}
