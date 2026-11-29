import { plainTalkTitle } from '../../src/shared/plain-title.ts'

const DEFAULT_TIMEOUT = 8000
// Native FSWatcher.close runs synchronously during a safe talk switch. On macOS
// it can exceed Playwright's unrelated 5s page default (one close measured at 5.72s on Pro).
// Bound the switch explicitly; keep the exact active-row and saved-content checks.
const TALK_OPEN_TIMEOUT = 30_000
const TALKS_PANEL = 'aside.talk-list.tl-panel'
const TALKS_TREE = `${TALKS_PANEL} .tl-tree`
const TALK_ROWS = `${TALKS_TREE} [data-talk-title]`
const startScreen = page => page.getByRole('region', { name: 'Vault Explorer', exact: true })
const talkMenu = page => page.getByTitle('Talk menu', { exact: true })

function errorDetail(error) {
  return error instanceof Error ? error.message : String(error)
}

export function talkRows(page) {
  return page.locator(TALK_ROWS)
}

export function talkSearchInput(page) {
  return page.locator(`${TALKS_PANEL} .tl-search input[aria-label="Filter talks"]`).first()
}

export function activeTalkRow(page) {
  return page.locator(`${TALK_ROWS}[aria-selected="true"]`).first()
}

export async function ensureTalksMode(page, { timeout = DEFAULT_TIMEOUT } = {}) {
  const panel = page.locator(TALKS_PANEL).first()
  if (await panel.isVisible().catch(() => false)) return panel

  const expandSidebar = page.locator('[data-sidebar-expand]').first()
  if (await expandSidebar.isVisible().catch(() => false)) {
    await expandSidebar.click()
  }

  const vault = page.getByRole('navigation', { name: 'Talk location' }).getByRole('button', { name: 'Vault', exact: true })
  try {
    if (!await panel.isVisible()) await vault.click({ timeout })
    await panel.waitFor({ state: 'visible', timeout })
  } catch (error) {
    throw new Error(
      `The Vault sidebar did not become available within ${timeout}ms: ${errorDetail(error)}`,
      { cause: error }
    )
  }
  return panel
}

export async function showSlidesSidebar(page) {
  const expand = page.getByRole('button', { name: 'Show sidebar', exact: true })
  if (await expand.isVisible()) await expand.click()
  const back = page.locator('[data-sidebar]').getByRole('button', { name: 'Slides', exact: true })
  if (await back.isVisible()) await back.click()
  await page.locator('[data-sidebar][data-slides-mode]').waitFor()
}

export async function waitForTalkList(page, { timeout = DEFAULT_TIMEOUT } = {}) {
  const panel = await ensureTalksMode(page, { timeout })
  try {
    await page.locator(TALKS_TREE).first().waitFor({ state: 'visible', timeout })
  } catch (error) {
    throw new Error(
      `Talks list did not become visible within ${timeout}ms: ${errorDetail(error)}`,
      { cause: error }
    )
  }
  return panel
}

// The Guide is the workspace entry point when a journey needs the Talks panel without an open talk.
export async function showTalksBeforeOpening(page, { timeout = DEFAULT_TIMEOUT } = {}) {
  const start = startScreen(page)
  await start.waitFor({ timeout })
  await page.evaluate(() => window.dispatchEvent(new Event('tw-guide-open')))
  await start.waitFor({ state: 'hidden', timeout })
  return waitForTalkList(page, { timeout })
}

async function returnToVaultRoot(page) {
  const vaultCrumb = page.locator(`${TALKS_PANEL} .tl-crumbs button`).filter({ hasText: /^Vault$/ }).first()
  if (await vaultCrumb.isVisible().catch(() => false)) {
    await vaultCrumb.click()
  }
}

async function mountedRowMatching(page, predicate) {
  const rows = await talkRows(page).evaluateAll((elements) => elements.map((element) => ({
    title: element.getAttribute('data-talk-title'),
    slug: element.getAttribute('data-talk-slug'),
    key: element.getAttribute('data-row-key'),
  })))
  const match = rows.find(predicate)
  if (match) {
    if (!match.key) throw new Error('talk row has no stable identity')
    const escaped = await page.evaluate((value) => CSS.escape(value), match.key)
    return page.locator(`${TALK_ROWS}[data-row-key=${escaped}]`)
  }
  return null
}

async function scrollForTalkRow(page, predicate, timeout) {
  const tree = page.locator(TALKS_TREE).first()
  await tree.evaluate((element) => { element.scrollTop = 0 })

  const deadline = Date.now() + timeout
  let previousTop = -1
  while (Date.now() < deadline) {
    const match = await mountedRowMatching(page, predicate)
    if (match) return match

    const position = await tree.evaluate((element) => {
      const maximum = Math.max(0, element.scrollHeight - element.clientHeight)
      const next = Math.min(maximum, element.scrollTop + Math.max(120, Math.floor(element.clientHeight * 0.8)))
      return { top: element.scrollTop, next, maximum }
    })
    const canAdvance = position.top < position.maximum
      && position.top !== previousTop
      && position.next !== position.top
    if (canAdvance) {
      previousTop = position.top
      await tree.evaluate((element, next) => { element.scrollTop = next }, position.next)
    }
    await page.waitForTimeout(60)
  }
  return null
}

function normaliseTalkTitle(title) {
  return String(title ?? '').trim().toLowerCase()
}

export async function talkRowByTitle(page, title, { timeout = DEFAULT_TIMEOUT } = {}) {
  const panel = await ensureTalksMode(page, { timeout })
  const folders = panel.getByRole('button', { name: 'Folders', exact: true })
  if (await folders.getAttribute('aria-pressed') !== 'true') await folders.click()
  await waitForTalkList(page, { timeout })
  await returnToVaultRoot(page)

  const requestedTitle = String(title).trim()
  const normalisedTitle = normaliseTalkTitle(requestedTitle)
  const search = talkSearchInput(page)
  await search.fill(requestedTitle)

  const row = await scrollForTalkRow(
    page,
    ({ title: candidate }) => normaliseTalkTitle(candidate) === normalisedTitle,
    timeout
  )
  if (row) return row

  await search.fill('').catch(() => {})
  throw new Error(`Talk row "${requestedTitle}" did not appear in the Talks list within ${timeout}ms`)
}

// The file list starts with every folder closed (0.34.0-preview.2 check), so a vault whose talks
// all live in folders shows no talk row at first. The helpers that walk the tree rather than search
// open every folder first, as ⌘→ (expand all subfolders) does for a person.
export async function expandAllFolders(page) {
  await page.locator(TALKS_PANEL).first().focus()
  await page.keyboard.press('Meta+ArrowRight')
  await page.waitForTimeout(100)
}

async function ensureTalkRowsShowing(page, timeout = DEFAULT_TIMEOUT) {
  // Wait for the tree to hold rows (talks or folders) before deciding the folders need opening.
  await page.locator(`${TALKS_TREE} [data-talk-title], ${TALKS_TREE} [data-folder-path]`).first()
    .waitFor({ state: 'attached', timeout }).catch(() => {})
  if (await talkRows(page).count() === 0) await expandAllFolders(page)
}

async function otherTalkRow(page, title, timeout) {
  await returnToVaultRoot(page)
  await talkSearchInput(page).fill('')
  await ensureTalkRowsShowing(page)
  const normalisedTitle = normaliseTalkTitle(title)
  return scrollForTalkRow(
    page,
    ({ title: candidate }) => candidate != null && normaliseTalkTitle(candidate) !== normalisedTitle,
    timeout
  )
}

// Editor journeys pick the view they exercise. Slide editing usually needs a source-backed
// card because the generated title has its own editor in the Talk details panel.
export async function showTalkView(page, view, { timeout = TALK_OPEN_TIMEOUT, editable = view === 'slide' } = {}) {
  const views = page.getByRole('group', { name: 'View', exact: true })
  const pane = page.locator(`[data-view="${view}"]`)
  const select = async name => {
    const button = views.getByRole('button', { name, exact: true })
    if (await button.getAttribute('aria-pressed', { timeout }) !== 'true') await button.click({ timeout })
  }
  await select(view[0].toUpperCase() + view.slice(1))
  if (view === 'slide') {
    await pane.locator('.workspace-slide-crumb strong').waitFor({ timeout })
    if (editable && !await pane.locator('.cm-content').isVisible()) {
      await select('Grid')
      await page.locator('[data-view="grid"] .grid-cell[data-block-index]:not([data-block-index=""])')
        .first().dblclick({ timeout })
    }
  }
  if (view === 'grid') await pane.waitFor({ timeout })
  else if (editable || view !== 'slide') await pane.locator('.cm-content').waitFor({ timeout })
}

export async function openTalkByTitle(
  page,
  title,
  { timeout = DEFAULT_TIMEOUT, forceReload = false, view = 'slide', editable } = {}
) {
  const start = startScreen(page)
  const menu = talkMenu(page)
  await start.or(menu).or(page.locator(TALKS_PANEL)).filter({ visible: true }).first().waitFor({ timeout })
  if (await start.isVisible()) {
    const label = plainTalkTitle(String(title ?? ''))
    await start.getByRole('button', { name: 'Titles', exact: true }).click({ timeout })
    await start.getByRole('combobox', { name: 'Search talks' }).fill(label, { timeout })
    const result = start.getByRole('group', { name: 'Search results' }).getByRole('button', { name: label, exact: true }).first()
    await result.click({ timeout, noWaitAfter: true })
    await start.waitFor({ state: 'hidden', timeout: TALK_OPEN_TIMEOUT })
    await menu.getByText(label, { exact: true }).waitFor({ timeout: TALK_OPEN_TIMEOUT })
    if (view) await showTalkView(page, view, { editable })
    return true
  }

  await waitForTalkList(page, { timeout })

  if (forceReload) {
    const other = await otherTalkRow(page, title, timeout)
    if (!other) {
      throw new Error(`Cannot force-reload talk "${title}": no different talk row appeared in the Talks list`)
    }
    await other.click()
    await page.waitForTimeout(300)
  }

  const row = await talkRowByTitle(page, title, { timeout })
  await row.click({ noWaitAfter: true })
  await page.locator(TALKS_PANEL).waitFor({ state: 'hidden', timeout: TALK_OPEN_TIMEOUT })
  await menu.getByText(plainTalkTitle(String(title ?? '').trim()), { exact: true }).waitFor({ timeout: TALK_OPEN_TIMEOUT })
  if (view) await showTalkView(page, view, { editable })
  return true
}

export async function openFirstTalk(page, { timeout = DEFAULT_TIMEOUT, view = 'slide', editable } = {}) {
  const start = startScreen(page)
  await start.or(talkMenu(page)).or(page.locator(TALKS_PANEL)).filter({ visible: true }).first().waitFor({ timeout })
  if (await start.isVisible()) {
    const recent = start.getByRole('group', { name: 'Recent talks', exact: true })
      .locator('button.vx-talk-open:enabled').first()
    await recent.click({ timeout, noWaitAfter: true })
    await start.waitFor({ state: 'hidden', timeout: TALK_OPEN_TIMEOUT })
    if (view) await showTalkView(page, view, { editable })
    return true
  }

  await waitForTalkList(page, { timeout })
  await returnToVaultRoot(page)
  await talkSearchInput(page).fill('')
  await ensureTalkRowsShowing(page)

  const row = await scrollForTalkRow(page, () => true, timeout)
  if (!row) {
    throw new Error(`No talk row appeared in the Talks list within ${timeout}ms`)
  }

  const title = await row.getAttribute('data-talk-title')
  await row.click()
  await page.locator(TALKS_PANEL).waitFor({ state: 'hidden', timeout: TALK_OPEN_TIMEOUT })
  await talkMenu(page).getByText(plainTalkTitle(title ?? ''), { exact: true }).waitFor({ timeout: TALK_OPEN_TIMEOUT })
  if (view) await showTalkView(page, view, { editable })
  return true
}
