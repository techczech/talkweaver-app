// Real-Electron check of the outline external-change guard (shared-talk ticket 01).
// Open a talk, change its outline file from outside the app (as another TalkWeaver on a shared cloud-synced
// folder would), and check:
//   (O) the app's own saves never raise the bar;
//   (B) an independent outside change raises the bar and waits for Keep the changes;
//   (S) conflicting editor and disk bytes are kept until the author chooses a merge result;
//   (R) choosing the disk slide adopts it, with the old editor and disk bytes retained in recovery;
//   (K) choosing the editor's slide writes it alongside independent disk edits;
//   (G) a rename-replace disk write raises the notice in Grid view;
//   (W) switching stays blocked during a conflict and succeeds after resolving it;
//   (C) closing stays blocked during a conflict and succeeds after resolving it;
//   (X) a refused save leaves a recovery copy, offered on reopen after a forced kill; the file changed on disk
//       meanwhile, so the offer is copy-only and every kept draft is saved beside the talk;
//   (X2) a failed write with the file unchanged, then a forced kill: reopening offers Restore, which saves it;
//   (N) renaming stays blocked during a conflict. The handoff is durable before adoption,
//       then equal bytes clear and differing ones stay available as an offer;
//   (F) renaming the folder that holds the open talk re-selects the talk at its new path: typing then
//       saves there (the old folder is not recreated), and the talk is guarded there (an outside change
//       raises the bar) — shared-talk ticket 08;
//   (D) deleting the folder that holds the open talk shows the removed-file bar; typing is refused (the
//       folder is not recreated) and kept in a recovery copy — ticket 08.
// All file assertions read the real files; editor assertions read CodeMirror's own document.
//
// Run: cd talk-weaver && npm run build >/dev/null 2>&1 && node e2e/diagnose-outline-disk-guard.mjs
import { evaluateMain, runInMain } from './lib/main-process-evaluate.mjs'
import { createAppScratch, launchApp } from './lib/launch-app.mjs'
import { openTalkByTitle, showTalkView, waitForTalkList } from './lib/talklist.mjs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'fs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO = join(__dirname, '..')

const results = []
function record(name, pass, detail) {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

const outline = (title, id) => [
  '---', `title: ${title}`, 'outline_version: 2', '---', '',
  `## Opening {id=${id}0sec}`, '',
  `### First slide {id=${id}1}`, '', 'First slide body text.', '',
  `### Second slide {id=${id}2}`, '', 'Second slide body text.', '',
].join('\n')
const TITLE = 'Guard Talk'
const OTHER = 'Other Talk'
const FOLDER_TITLE = 'Folder Talk'

await using fixture = createAppScratch()
const tempRoot = fixture.root
const vault = join(tempRoot, 'vault')
const userDataDir = join(tempRoot, 'userData')
const recoveryDir = join(userDataDir, 'recovery')
mkdirSync(join(vault, 'guard-talk'), { recursive: true })
mkdirSync(join(vault, 'other-talk'), { recursive: true })
mkdirSync(join(vault, 'topic-a', 'folder-talk'), { recursive: true })
writeFileSync(join(vault, 'topic-a', 'folder-talk', 'folder-talk-outline.md'), outline(FOLDER_TITLE, 'fld'))
mkdirSync(userDataDir, { recursive: true })
const OUTLINE_PATH = join(vault, 'guard-talk', 'guard-talk-outline.md')
const OTHER_PATH = join(vault, 'other-talk', 'other-talk-outline.md')
writeFileSync(OUTLINE_PATH, outline(TITLE, 'grd'))
writeFileSync(OTHER_PATH, outline(OTHER, 'oth'))
writeFileSync(join(userDataDir, 'config.json'), JSON.stringify({ vaultRoot: vault, openInView: 'outline' }, null, 2))

const disk = () => readFileSync(OUTLINE_PATH, 'utf8')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BAR = '[data-testid="outline-disk-change-bar"]'
const diskNoticeTimeout = 60_000
const review = () => page.getByTestId('outline-merge-sheet')
const card = title => review().locator('article').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
const apply = () => review().getByRole('button', { name: 'Apply to the file', exact: true })
const testTrash = join(tempRoot, 'trash')
const recoveryCopies = () => { try { return readdirSync(recoveryDir).filter((f) => f.endsWith('-outline.md')) } catch { return [] } }

let app
let page
async function launch() {
  app = (await launchApp({ scratch: fixture, userData: userDataDir, env: { ...process.env, TW_E2E_TRASH_DIR: testTrash }, args: ['.', '--use-mock-keychain'] })).app
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1200)
}

// Quits the app; a close still held (a failing run) is forced.
async function closeApp() {
  if (!app) return
  const proc = app.process()
  await Promise.race([fixture.closeApp(app).catch(() => undefined), sleep(8000)])
  try { proc.kill('SIGKILL') } catch { /* already gone */ }
  app = null
}
async function editorText() {
  return page.evaluate(() => {
    const el = document.querySelector('.cm-content')
    const tile = el && el.cmTile
    const view = tile && tile.root && tile.root.view
    return view ? view.state.doc.toString() : null
  })
}
async function typeAtEndOf(lineText, text) {
  await page.locator('.cm-content .cm-line', { hasText: lineText }).first().click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(text)
}
async function typeAtDocumentLineEnd(lineText, text) {
  const editor = page.locator('[data-view="outline"] .cm-content[contenteditable="true"]')
  await editor.evaluate((element, needle) => {
    const view = element.cmTile.root.view
    for (let n = 1; n <= view.state.doc.lines; n++) {
      const line = view.state.doc.line(n)
      if (!line.text.includes(needle)) continue
      view.focus()
      view.dispatch({ selection: { anchor: line.to }, scrollIntoView: true })
      return
    }
    throw new Error(`The Outline editor does not hold "${needle}"`)
  }, lineText)
  await page.keyboard.insertText(text)
}
const visible = async (selector) => (await page.locator(selector).count()) > 0 && page.locator(selector).first().isVisible()
const barVisible = () => visible(BAR)
const barText = async () => ((await page.locator(BAR).first().innerText().catch(() => '')) || '').replace(/\s+/g, ' ')
const activeTitle = async () => ((await page.getByTitle('Talk menu', { exact: true }).textContent({ timeout: 1000 }).catch(() => '')) || '').trim()
async function waitFor(fn, ms, step = 50) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (await fn()) return Date.now() - start
    await sleep(step)
  }
  return null
}
async function openTalk(title) {
  await openTalkByTitle(page, title, { view: 'outline' })
  if (await waitFor(async () => (await activeTitle()) === title && (await editorText())?.includes('First slide body text.'), 6000) === null) {
    throw new Error(`The Outline editor did not open ${title}`)
  }
}
// Clicks a talk row without waiting for the switch (the sheet may hold it).
async function clickTalkRow(title) {
  await waitForTalkList(page)
  await page.locator(`aside.talk-list.tl-panel .tl-tree [data-talk-title="${title}"]`).first().click()
}
const SECOND_BODY = 'Second slide body text.'
async function stageConflict(mine, theirs, extra, typeMarker = typeAtEndOf) {
  const before = disk()
  await typeMarker(SECOND_BODY, ' ' + mine)
  const typed = await editorText()
  if (!typed?.split('\n').some(line => line.includes(SECOND_BODY) && line.includes(mine))) {
    throw new Error(`The editor did not add ${mine} to the conflicting line`)
  }
  if (disk() !== before) throw new Error(`The edit ${mine} reached disk before the outside change`)
  const outside = before.replace(SECOND_BODY, SECOND_BODY + ' ' + theirs) + (extra ?? '')
  writeFileSync(OUTLINE_PATH, outside)
  const bar = await waitFor(barVisible, diskNoticeTimeout)
  await review().waitFor()
  return { bar, outside }
}
async function stayHere() {
  await review().getByRole('button', { name: 'Decide later', exact: true }).click()
  await review().waitFor({ state: 'hidden' })
}
async function chooseVersion(choice) {
  await review().getByRole('button', { name: choice, exact: true }).click()
  await review().getByRole('button', { name: 'Apply to the file', exact: true }).click()
  await review().waitFor({ state: 'hidden' })
}
function hasMergeSnapshot(marker) {
  const dir = join(recoveryDir, 'merges')
  return existsSync(dir) && readdirSync(dir).filter((file) => file.endsWith('.json')).some((file) => {
    const data = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    return data.mine?.includes(marker) && typeof data.disk === 'string' && typeof data.base === 'string'
  })
}

try {
  await launch()
  await openTalk(TITLE)

  // (O) Own saves never raise the bar.
  await typeAtEndOf('First slide body text.', ' OWNMARK')
  const ownSaved = await waitFor(async () => disk().includes('OWNMARK'), 5000)
  await sleep(2200)
  record('own save lands and never raises the bar', ownSaved !== null && !(await barVisible()), `saved after ${ownSaved}ms, bar=${await barVisible()}`)

  // (B) Independent disk change. The bar appears before the editor adopts it.
  const theirs = disk() + '\n### Their slide {id=grd3}\n\nWritten by the other TalkWeaver.\n'
  writeFileSync(OUTLINE_PATH, theirs)
  const barAfter = await waitFor(barVisible, diskNoticeTimeout)
  const text1 = await barText()
  if (process.env.TW_E2E_SHOT && barAfter !== null) await page.screenshot({ path: process.env.TW_E2E_SHOT })
  await review().waitFor()
  const unchangedBeforeChoice = (await editorText()) !== theirs && disk() === theirs
  await review().getByRole('button', { name: /^Keep the changes?$/ }).click()
  const adopted = await waitFor(async () => (await editorText()) === theirs, 4000)
  record('an independent disk edit stays out of the editor until Keep the changes',
    barAfter !== null && /Disk edits are waiting to be merged.*Review merge/.test(text1) && unchangedBeforeChoice && adopted !== null && !(await review().isVisible()),
    'bar=' + barAfter + 'ms, adopted=' + (adopted !== null) + ', text=' + text1)

  // (S) Both sides edited the same slide. An unresolved merge cannot overwrite the outside bytes.
  const conflict = await stageConflict('MINEMARK', 'THEIRMARK')
  await card('Second slide').getByRole('img', { name: 'Second slide — This window' }).waitFor({ timeout: diskNoticeTimeout })
  await card('Second slide').getByRole('img', { name: 'Second slide — On disk' }).waitFor({ timeout: diskNoticeTimeout })
  const unresolvedWindow = await editorText()
  await page.keyboard.press('ControlOrMeta+z')
  record('an open merge review keeps workspace Undo from changing its input', await editorText() === unresolvedWindow)
  const mineInReview = await card('Second slide').locator('del').allTextContents()
  const theirsInReview = await card('Second slide').locator('ins').allTextContents()
  await sleep(1800)
  record('an unresolved conflict keeps the typed and outside versions and writes neither over the other',
    conflict.bar !== null && disk() === conflict.outside && mineInReview.join('').includes('MINEMARK') &&
      theirsInReview.join('').includes('THEIRMARK') && await review().getByRole('button', { name: 'Apply to the file', exact: true }).isDisabled(),
    'outside file unchanged=' + (disk() === conflict.outside))
  record('conflicting text is kept in a durable recovery bundle', hasMergeSnapshot('MINEMARK'))

  // (R) Decide later writes nothing. Reopen and choose the disk slide, then verify the archived inputs.
  const beforeReview = await editorText()
  await stayHere()
  record('Decide later leaves the file and window bytes as reviewed', disk() === conflict.outside && await editorText() === beforeReview)
  await page.locator(BAR).getByRole('button', { name: 'Review merge', exact: true }).click()
  await chooseVersion('Take the disk version')
  const reloaded = await waitFor(async () => (await editorText()) === conflict.outside && !(await barVisible()), 4000)
  record('Take the disk version adopts the outside version and clears the notice', reloaded !== null)
  const snapshots = readdirSync(join(recoveryDir, 'merges')).filter(file => file.endsWith('.json'))
    .map(file => JSON.parse(readFileSync(join(recoveryDir, 'merges', file), 'utf8')))
  record('the pre-merge editor and disk bytes remain available in recovery',
    snapshots.some(snapshot => snapshot.mine === beforeReview && snapshot.disk === conflict.outside))
  await typeAtEndOf('Written by the other TalkWeaver.', ' AFTER_ACCEPT')
  const nextSave = await waitFor(async () => {
    const saved = disk()
    return saved.includes('AFTER_ACCEPT') && !saved.includes('MINEMARK') && !(await barVisible()) && saved === await editorText()
  }, 5000)
  record('after accepting the disk version, the next edit saves normally', nextSave !== null,
    `marker on disk=${disk().includes('AFTER_ACCEPT')}, editor matches disk=${disk() === await editorText()}, bar=${await barVisible()}`)

  // (K) Take the editor's slide and keep an independent new disk slide in the same merge.
  const mixed = await stageConflict('KEEPMARK', 'OVERLAPMARK')
  const windowBeforeMerge = await editorText()
  const nextDisk = mixed.outside.replace('### Their slide', '### Independent disk slide {id=grd4}\n\nAnother outside edit.\n\n### Their slide')
  writeFileSync(OUTLINE_PATH, nextDisk)
  const refresh = review().getByRole('button', { name: 'Refresh review', exact: true })
  await refresh.waitFor({ timeout: diskNoticeTimeout })
  record('a further disk edit waits for an explicit refresh', await apply().isDisabled() && await card('Independent disk slide').count() === 0)
  await refresh.click()
  const independent = card('Independent disk slide').getByRole('button', { name: 'Take the new slide from disk', exact: true })
  await independent.waitFor()
  record('the independent disk slide is preset to keep the change', await independent.getAttribute('aria-pressed') === 'true')
  await card('Second slide').getByRole('button', { name: "Keep this window's version", exact: true }).click()
  await apply().click()
  await review().waitFor({ state: 'hidden' })
  const kept = await waitFor(async () => disk().includes('KEEPMARK') && !(await barVisible()), 5000)
  record('Keep this window’s version saves the typed slide and carries forward the independent disk slide',
    mixed.bar !== null && kept !== null && disk().includes('Another outside edit.') &&
      !disk().includes('OVERLAPMARK') && disk() === await editorText())

  await page.locator('.cm-content[contenteditable="true"]').focus()
  await page.keyboard.press('ControlOrMeta+z')
  const undone = await waitFor(async () => await editorText() === windowBeforeMerge && disk() === windowBeforeMerge, 6000)
  record('one Undo restores the exact window text and the disk edits remain in the archive', undone !== null &&
    readdirSync(join(recoveryDir, 'merges')).some(file => file.endsWith('.json') &&
      JSON.parse(readFileSync(join(recoveryDir, 'merges', file), 'utf8')).disk === nextDisk))

  // (G) A temp file renamed over the outline still raises the notice in Grid view.
  await page.getByTestId('grid-toggle').click()
  const temp = join(dirname(OUTLINE_PATH), '.guard-talk-outline.md.sync-tmp')
  const renamedOver = disk() + '\n### Renamed-over slide {id=grd5}\n\nReplaced by rename.\n'
  writeFileSync(temp, renamedOver)
  renameSync(temp, OUTLINE_PATH)
  const gridBar = await waitFor(barVisible, diskNoticeTimeout)
  const inGrid = await page.getByTestId('grid-toggle').evaluate(button => button.classList.contains('pane-btn--active'))
  await review().getByRole('button', { name: /^Keep the changes?$/ }).click()
  const gridAdopted = await waitFor(async () => !(await barVisible()), 3000)
  record('Grid view shows the bar for a rename-replace change',
    gridBar !== null && inGrid && gridAdopted !== null && disk() === renamedOver, 'after ' + gridBar + 'ms, grid=' + inGrid)
  await page.getByTestId('outline-toggle').click()

  // (W) The pending conflict stops a talk switch. After choosing a version, retry the switch.
  const switchConflict = await stageConflict('SWITCHMARK', 'DISKSWITCH')
  await stayHere()
  await clickTalkRow(OTHER)
  await review().waitFor()
  const stayed = (await activeTitle()) === TITLE && disk() === switchConflict.outside &&
    (await card('Second slide').locator('del').allTextContents()).join('').includes('SWITCHMARK')
  record('switching talks with a conflict opens review and keeps the current talk and typing',
    switchConflict.bar !== null && stayed)
  await chooseVersion("Keep this window's version")
  await clickTalkRow(OTHER)
  const switched = await waitFor(async () => (await activeTitle()) === OTHER, 5000)
  record('after resolving the conflict the switch saves the typing', switched !== null &&
    disk().includes('SWITCHMARK') && !disk().includes('DISKSWITCH'))

  // (C) A conflict also holds the window open. Resolve it and retry the close.
  await openTalk(TITLE)
  const closeConflict = await stageConflict('CLOSEMARK', 'DISKCLOSE')
  await stayHere()
  const editorWindow = await app.browserWindow(page)
  let pageClosed = false
  page.once('close', () => { pageClosed = true })
  await runInMain(app, (w) => w.close(), undefined, editorWindow)
  await review().waitFor()
  const heldOpen = !pageClosed && disk() === closeConflict.outside
  await chooseVersion("Keep this window's version")
  await runInMain(app, (w) => w.close(), undefined, editorWindow)
  const closed = await waitFor(async () => pageClosed, 5000)
  record('closing with a merge conflict keeps the window open; resolving it allows close with the edits saved',
    closeConflict.bar !== null && heldOpen && closed !== null && disk().includes('CLOSEMARK') && !disk().includes('DISKCLOSE'))
  await closeApp()

  // (X) A refused save, then a forced kill: the recovery copy is offered on the next open.
  await launch()
  await openTalk(TITLE)
  // Target the document line after relaunch; the editor can wrap the accumulated markers.
  await stageConflict('CRASHMARK', 'DISKCRASH', undefined, typeAtDocumentLineEnd)
  await waitFor(async () => recoveryCopies().length === 1, 5000)
  const copies = recoveryCopies()
  const copyOk = copies.length === 1 && /^guard-talk-[0-9a-f]{12}-\d{4}-\d\d-\d\dT[\d-]+Z-outline\.md$/.test(copies[0]) && readFileSync(join(recoveryDir, copies[0]), 'utf8').includes('CRASHMARK')
  app.process().kill('SIGKILL')
  app = null
  await sleep(800)
  await launch()
  await openTalk(TITLE)
  // The kept text was typed against the file as it was before DISKCRASH landed, so its base no longer matches
  // the file on disk. Restoring it would overwrite the outside edit; the offer is copy-only (spec D, PR 586):
  // the text is saved to a new file beside the talk and the outline keeps the outside version.
  const diskAtReopen = disk()
  const offer = await waitFor(async () => (await barVisible()) && /Unsaved text from .* was kept/.test(await barText()), 4000)
  const offerText = await barText()
  const copyOnly = /file has changed/.test(offerText) &&
    await page.locator(BAR).getByRole('button', { name: 'Restore my unsaved text' }).count() === 0
  // One loss can leave more than one kept draft (the refused save's copy and the editor journal's last draft);
  // each is offered in turn. Save every one as a copy; none may be dropped.
  const copiesDir = join(tempRoot, 'saved-copies')
  mkdirSync(copiesDir, { recursive: true })
  await runInMain(app, ({ dialog }, dir) => {
    let n = 0
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${dir}/guard-talk-unsaved-${++n}.md` })
  }, copiesDir)
  const savedCopies = () => readdirSync(copiesDir).sort().map(f => readFileSync(join(copiesDir, f), 'utf8'))
  let offersSaved = 0
  while (offersSaved < 4 && /Unsaved text from/.test(await barText())) {
    await page.locator(BAR).getByRole('button', { name: 'Save my text as a copy' }).click()
    if (await waitFor(async () => savedCopies().length > offersSaved, 5000) === null) break
    offersSaved++
    await waitFor(async () => recoveryCopies().length === 0 && !/Unsaved text from/.test(await barText()), 1500)
  }
  const keptCopies = savedCopies()
  const savedCopy = keptCopies.some(text => text.includes('CRASHMARK')) ? offersSaved : null
  const cleared = await waitFor(async () => recoveryCopies().length === 0 && !/Unsaved text from/.test(await barText()), 5000)
  const outlineKept = disk() === diskAtReopen && disk().includes('DISKCRASH') && !disk().includes('CRASHMARK')
  record('after a forced kill, reopening offers the kept text; the file changed on disk, so it is copy-only: Save my text as a copy writes it beside the talk, the outline keeps the outside edit, and the offer is cleared',
    copyOk && offer !== null && copyOnly && savedCopy !== null && cleared !== null && outlineKept,
    `copy=${JSON.stringify(copies)} ok=${copyOk}, offer=${offer}ms "${offerText}", copyOnly=${copyOnly}, saved copies=${keptCopies.length} (with CRASHMARK ${keptCopies.filter(t => t.includes('CRASHMARK')).length}, distinct ${new Set(keptCopies).size}), cleared=${cleared !== null}, outline kept=${outlineKept}, copies after=${recoveryCopies().length}, bar after="${await barText()}"`)

  // (X2) A failed write with the file unchanged on disk, then a forced kill: the kept text still matches its base,
  // so reopening offers "Restore my unsaved text", which restores it and saves it into the talk.
  const talkDir = dirname(OUTLINE_PATH)
  const unlockTalk = () => { try { chmodSync(talkDir, 0o755); chmodSync(OUTLINE_PATH, 0o644) } catch { /* already open */ } }
  let failedCopy = null, restoreOffer = null, restoreText = '', restoredText = null, restoredSave = null
  const diskBeforeFailure = disk()
  try {
    chmodSync(OUTLINE_PATH, 0o444); chmodSync(talkDir, 0o555)
    await typeAtDocumentLineEnd('First slide body text.', ' PERMMARK')
    failedCopy = await waitFor(async () => recoveryCopies().some(f => readFileSync(join(recoveryDir, f), 'utf8').includes('PERMMARK')), 10_000)
  } finally { unlockTalk() }
  const unchangedOnDisk = disk() === diskBeforeFailure
  app.process().kill('SIGKILL')
  app = null
  await sleep(800)
  await launch()
  await openTalk(TITLE)
  restoreOffer = await waitFor(async () => (await barVisible()) && /Restore my unsaved text/.test(await barText()), 4000)
  restoreText = await barText()
  if (restoreOffer !== null) {
    await page.locator(BAR).getByRole('button', { name: 'Restore my unsaved text' }).click()
    restoredText = await waitFor(async () => (await editorText())?.includes('PERMMARK'), 3000)
    restoredSave = await waitFor(async () => disk().includes('PERMMARK') && recoveryCopies().length === 0, 5000)
  }
  // A later journal draft of the same typing may be offered next (the file has now changed, so copy-only).
  // It must hold the same typing; save it as a copy so nothing is dropped.
  const laterDrafts = []
  const laterDir = join(tempRoot, 'saved-copies-x2')
  mkdirSync(laterDir, { recursive: true })
  await runInMain(app, ({ dialog }, dir) => {
    let n = 0
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${dir}/guard-talk-later-${++n}.md` })
  }, laterDir)
  while (laterDrafts.length < 4 && /Unsaved text from/.test(await barText())) {
    const offered = await page.evaluate(async paths => {
      for (const path of paths) { const offer = await window.tw.talk.outlineRecovery(path); if (offer) return offer.text }
      return null
    }, [OUTLINE_PATH, realpathSync(OUTLINE_PATH)])
    laterDrafts.push(offered ?? '')
    await page.locator(BAR).getByRole('button', { name: 'Save my text as a copy' }).click()
    if (await waitFor(async () => readdirSync(laterDir).length >= laterDrafts.length, 5000) === null) break
    await waitFor(async () => !/Unsaved text from/.test(await barText()), 1500)
  }
  const laterKept = laterDrafts.every(text => text.includes('PERMMARK')) &&
    readdirSync(laterDir).every(f => readFileSync(join(laterDir, f), 'utf8').includes('PERMMARK'))
  record('a failed write with the file unchanged, then a forced kill: reopening offers "Restore my unsaved text"; it restores and saves, and the copy is deleted',
    failedCopy !== null && unchangedOnDisk && restoreOffer !== null && restoredText !== null && restoredSave !== null && laterKept && !(await barVisible()),
    `kept=${failedCopy !== null}, disk unchanged=${unchangedOnDisk}, offer=${restoreOffer}ms "${restoreText}", restored=${restoredText !== null}, saved=${restoredSave !== null}, later drafts=${laterDrafts.length} (all hold the typing: ${laterKept}), copies after=${recoveryCopies().length}, bar after="${await barText()}"`)

  // (N) Rename the open talk with the bar up: the leave check runs before the folder moves.
  const renameConflict = await stageConflict('RENAMEMARK', 'DISKRENAME')
  await stayHere()
  const NEW_TITLE = 'Guard Talk Renamed'
  const NEW_PATH = join(vault, 'guard-talk-renamed', 'guard-talk-renamed-outline.md')
  const SECOND_TITLE = 'Guard Talk Moved Again'
  const SECOND_PATH = join(vault, 'guard-talk-moved-again', 'guard-talk-moved-again-outline.md')
  async function askRename(title = TITLE, nextTitle = NEW_TITLE) {
    await waitForTalkList(page)
    // Since talks open in Grid from the sidebar (PR 573), a click on the open talk's row leaves the keyboard
    // focus off the row, so F2 has no row to act on; ask through the row's own Actions here menu instead.
    await page.locator(`aside.talk-list.tl-panel .tl-tree [data-talk-title="${title}"]`).first().click({ button: 'right' })
    await page.getByRole('dialog', { name: 'Actions here' })
      .locator('[data-actions-here-row="browser.rename"]').click({ timeout: 5000 })
    const input = page.locator(`[role="dialog"][aria-label^="Rename"] input`).first()
    await input.fill(nextTitle)
    await input.press('Enter')
  }
  await askRename()
  await review().waitFor()
  const notRenamed = existsSync(OUTLINE_PATH) && !existsSync(NEW_PATH) && disk() === renameConflict.outside &&
    (await card('Second slide').locator('del').allTextContents()).join('').includes('RENAMEMARK')
  await chooseVersion("Keep this window's version")
  const mergedBeforeRename = await waitFor(() => disk().includes('RENAMEMARK') &&
    !disk().includes('DISKRENAME') && recoveryCopies().length === 0, 5000)
  // Observe the durable buffer at the destination's first editor read. Once that read
  // adopts identical bytes, recovery is meant to remove the redundant handoff.
  await runInMain(app, ({ ipcMain }, { paths, recoveryDir }) => {
    const fs = process.getBuiltinModule('node:fs')
    const { join } = process.getBuiltinModule('node:path')
    const handlers = ipcMain._invokeHandlers
    const readOutline = handlers.get('talk:read-outline')
    const observed = new Map()
    handlers.set('talk:read-outline', async (event, outline, opts) => {
      if (opts?.forEditor !== true || !paths.includes(outline) || observed.has(outline)) {
        return readOutline(event, outline, opts)
      }
      const destination = fs.realpathSync(outline)
      const disk = fs.readFileSync(destination, 'utf8')
      const handoff = fs.readdirSync(recoveryDir).filter(name => name.endsWith('-outline.md')).find(name => {
        const file = join(recoveryDir, name)
        return fs.existsSync(file + '.path') && fs.readFileSync(file + '.path', 'utf8').trim() === destination
      })
      const copy = handoff ? fs.readFileSync(join(recoveryDir, handoff), 'utf8') : null
      const entry = { disk, copy, handoff, finished: false }
      observed.set(outline, entry)
      if (outline === paths[1]) {
        // The filesystem can change after the handoff is saved and before the editor loads.
        fs.writeFileSync(destination, disk.replace('RENAMEMARK', 'DISKMOVE'), 'utf8')
      }
      const loaded = await readOutline(event, outline, opts)
      entry.finished = true
      return loaded
    })
    globalThis.moveHandoffs = observed
    globalThis.stopMoveHandoffProbe = () => handlers.set('talk:read-outline', readOutline)
  }, { paths: [NEW_PATH, SECOND_PATH], recoveryDir })
  async function openedMove(from, to, marker) {
    const moved = await waitFor(() => existsSync(to) && !existsSync(from), 10_000)
    if (moved === null) return null
    await showTalkView(page, 'outline')
    const loaded = await waitFor(async () =>
      await evaluateMain(app, (_electron, path) => globalThis.moveHandoffs.get(path)?.finished, to) &&
      (await editorText())?.includes(marker), 10_000)
    return loaded === null ? null : evaluateMain(app, (_electron, path) => globalThis.moveHandoffs.get(path), to)
  }
  const recoveryOffer = path => page.evaluate(path => window.tw.talk.outlineRecovery(path), path)
  try {
    await askRename()
    const identical = await openedMove(OUTLINE_PATH, NEW_PATH, 'RENAMEMARK')
    const beforeOpen = !!identical && identical.copy === identical.disk
    const movedText = identical ? readFileSync(NEW_PATH, 'utf8') : ''
    const cleared = beforeOpen && !existsSync(join(recoveryDir, identical.handoff)) &&
      (await recoveryOffer(NEW_PATH))?.text !== identical.copy
    record('rename waits for conflict review, saves the typing before adoption and clears the identical handoff after opening',
      notRenamed && mergedBeforeRename !== null && beforeOpen && cleared &&
        movedText.includes('RENAMEMARK') && !movedText.includes('DISKRENAME'),
      `held=${notRenamed}, saved before retry=${mergedBeforeRename !== null}, durable before opening=${beforeOpen}, typed text on disk=${movedText.includes('RENAMEMARK')}, duplicate cleared=${cleared}`)

    let differing = null, frozen = null
    if (identical) {
      await askRename(NEW_TITLE, SECOND_TITLE)
      differing = await openedMove(NEW_PATH, SECOND_PATH, 'DISKMOVE')
      if (differing) {
        await waitFor(async () => {
          const offer = await recoveryOffer(SECOND_PATH)
          if (offer?.text !== differing.copy) return false
          frozen = offer
          return true
        }, 5000)
      }
    }
    const durable = !!differing && differing.copy === differing.disk && differing.copy.includes('RENAMEMARK')
    const outsideKept = !!differing && readFileSync(SECOND_PATH, 'utf8').includes('DISKMOVE')
    record('a destination changed after handoff loads the outside edit and retains the differing buffer as a copy-only offer',
      durable && outsideKept && !!frozen && frozen.canRestore === false &&
        !existsSync(join(recoveryDir, differing.handoff)),
      `durable before opening=${durable}, outside edit kept=${outsideKept}, frozen offer=${!!frozen}, copy only=${frozen?.canRestore === false}`)
  } finally {
    await runInMain(app, () => globalThis.stopMoveHandoffProbe())
  }

  // (F) Rename the folder holding the open talk: the talk is re-selected at its new path.
  const FOLDER_OLD = join(vault, 'topic-a', 'folder-talk', 'folder-talk-outline.md')
  const FOLDER_NEW = join(vault, 'topic-b', 'folder-talk', 'folder-talk-outline.md')
  const folderDisk = () => readFileSync(FOLDER_NEW, 'utf8')
  async function folderAction(folderRel, action) {
    await waitForTalkList(page)
    await page.locator('aside.talk-list.tl-panel .tl-search input[aria-label="Filter talks"]').first().fill('')
    await page.locator(`aside.talk-list.tl-panel .tl-tree [data-folder-path="${folderRel}"]`).first().click({ button: 'right' })
    await page.getByRole('dialog', { name: 'Actions here' })
      .locator(`[data-actions-here-row="folder.${action}"]`).click({ timeout: 5000 })
  }
  await openTalk(FOLDER_TITLE)
  await typeAtEndOf('First slide body text.', ' BEFOREFOLDER')
  await folderAction('topic-a', 'rename')
  const folderInput = page.locator('[role="dialog"][aria-label^="Rename folder"] input').first()
  await folderInput.fill('topic-b')
  await folderInput.press('Enter')
  const folderMoved = await waitFor(async () => existsSync(FOLDER_NEW) && !existsSync(join(vault, 'topic-a')), 5000)
  await sleep(1200) // the re-select reloads the editor from the new path
  await typeAtEndOf('Second slide body text.', ' AFTERFOLDER')
  const savedThere = await waitFor(async () => existsSync(FOLDER_NEW) && folderDisk().includes('AFTERFOLDER'), 5000)
  const editorAfter = await editorText()
  record('renaming the folder that holds the open talk re-selects it: the next save lands at the new path, the old folder is not recreated',
    folderMoved !== null && savedThere !== null && folderDisk().includes('BEFOREFOLDER') && !existsSync(FOLDER_OLD) && !existsSync(join(vault, 'topic-a')) && (await activeTitle()) === FOLDER_TITLE && !(await barVisible()),
    `moved=${folderMoved !== null}, saved at new path=${savedThere !== null}, before-typing kept=${existsSync(FOLDER_NEW) && folderDisk().includes('BEFOREFOLDER')}, old recreated=${existsSync(join(vault, 'topic-a'))}, title="${await activeTitle()}", bar=${await barVisible()}`)
  const editedAfterMove = folderDisk() + '\n### Outside after folder rename {id=fld3}\n\nOutside at the new path.\n'
  writeFileSync(FOLDER_NEW, editedAfterMove)
  const guardedThere = await waitFor(barVisible, diskNoticeTimeout)
  let adoptedThere = null
  if (guardedThere !== null) {
    await review().getByRole('button', { name: /^Keep the changes?$/ }).click()
    adoptedThere = await waitFor(async () => (await editorText()) === editedAfterMove && !(await barVisible()), 4000)
  }
  record('after the folder rename the talk is guarded at its new path (an outside change raises the bar)',
    guardedThere !== null && editorAfter?.includes('AFTERFOLDER') && adoptedThere !== null,
    `bar after ${guardedThere}ms, adopted=${adoptedThere !== null}`)

  // (D) Delete the folder holding the open talk: the removed-file bar; typing is refused and kept.
  await folderAction('topic-b', 'delete')
  await page.getByRole('dialog', { name: 'Delete this folder?' })
    .getByRole('button', { name: 'Delete', exact: true }).click({ timeout: 5000 })
  const removedBar = await waitFor(async () => (await barVisible()) && /removed on disk/.test(await barText()), diskNoticeTimeout)
  const removedText = await barText()
  await typeAtEndOf('Second slide body text.', ' AFTERDELETE')
  await sleep(2600) // past the 1.5 s autosave: refused
  const deleteCopies = recoveryCopies()
  const keptInCopy = deleteCopies.some((f) => readFileSync(join(recoveryDir, f), 'utf8').includes('AFTERDELETE'))
  record('deleting the folder that holds the open talk shows the removed-file bar; typing is refused (nothing recreated) and kept in a recovery copy',
    removedBar !== null && !existsSync(join(vault, 'topic-b')) && keptInCopy && (await editorText())?.includes('AFTERDELETE') && (await activeTitle()) === FOLDER_TITLE,
    `bar=${removedBar}ms "${removedText}", folder recreated=${existsSync(join(vault, 'topic-b'))}, copies=${JSON.stringify(deleteCopies)} kept=${keptInCopy}`)
} catch (e) {
  record('disk-guard harness completed without throwing', false, String(e && e.stack ? e.stack : e))
} finally {
  const failed = results.filter((r) => !r.pass)
  console.log(`\n=== OUTLINE DISK GUARD SUMMARY: ${results.length - failed.length}/${results.length} passed ===`)
  await closeApp()
  process.exitCode = failed.length === 0 ? 0 : 1
}
