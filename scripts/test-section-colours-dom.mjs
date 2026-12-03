// =============================================================================
// Section lead colours, rendered in Chromium (skin/zz-x-ocean-70-section-colours.css). 1600x900.
//
//   1. scripts/fixtures/ocean-look/section-colours-outline.md has five sections, so the default rotation gives the five
//      leads once each. Walked with Next from the first slide to the last; on each slide the computed paint of what
//      takes the lead is compared with the design (handoff-0.44-basics.md, frames l1 to l5, S01, S02, S04, S13):
//      the divider's field, title and number (the light-amber disc), the full statement's field and type, the light
//      statement's rule, the side rail and its title, the title tab and its type, the title slide's disc. The current
//      item of a reveal stays an Ocean fill with a white label in every section.
//   2. `palette: bold`: every section amber (no section-colours line).
//   3. `palette: classic`: no slide carries the lead stamp, and the deck's pixels are the same with and without the
//      section-colours stylesheet (every slide, every step, animations settled). The compiled classic markup is
//      compared with main's in test-section-colours-classic.mjs's recorded reference.
// =============================================================================
import { strict as assert } from 'node:assert'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { prepareSource } from '../compiler/scripts/lib/08-source-adapters.mjs'
import { ensurePresenterTemplate } from './build-deck-styles.mjs'
import { walkSlides } from './lib/slide-readability.mjs'

const hardStop = setTimeout(() => { console.error('test-section-colours-dom: hard timeout'); process.exit(124) }, 15 * 60 * 1000)
hardStop.unref()

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
mkdirSync(join(repo, '.audit-local'), { recursive: true })
const work = mkdtempSync(join(repo, '.audit-local/section-colours-'))
process.on('exit', () => rmSync(work, { recursive: true, force: true }))
await ensurePresenterTemplate()
const FIXTURE = join(repo, 'scripts/fixtures/ocean-look/section-colours-outline.md')
const SKIN = readFileSync(join(repo, 'compiler/assets/styles/skin/zz-x-ocean-70-section-colours.css'), 'utf8')

const CLASSIC_SKIN_MEDIA = '(min-width: 0px) and (min-height: 0px)'

async function compile(name, text, { toggleSkin = false } = {}) {
  const model = await prepareSource(FIXTURE, text, name, statSync(FIXTURE), undefined, { allowedAssetRoots: [dirname(FIXTURE)] })
  let html = String(model.fullHtml)
  if (toggleSkin) {
    assert.ok(html.includes(SKIN), 'the deck carries the section-colours stylesheet')
    // A media group gives the test a switch at the stylesheet's existing cascade position.
    html = html.replace(SKIN, () => `@media ${CLASSIC_SKIN_MEDIA} {\n${SKIN}\n}`)
  }
  const path = join(work, `${name}.html`)
  writeFileSync(path, html, 'utf8')
  return { model, path, html }
}

const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`
const OCEAN = rgb('#1273C4'), DEEP = rgb('#0D5A9E'), AMBER = rgb('#FF9F1C'), WHITE = rgb('#FFFFFF'), LIGHT = rgb('#F2F4F7'), INK = rgb('#16181D')
// What each lead paints (design record: frames l1-1..l5-3, S13 in four leads; light-amber's rail as built, see the build record).
const expectedLeadColours = (main, deep) => ({
  blue:          { field: main, dividerTitle: WHITE, number: WHITE, statement: WHITE, rule: main, rail: main, railTitle: WHITE, tab: main, tabType: WHITE },
  amber:         { field: AMBER, dividerTitle: INK, number: INK, statement: INK, rule: AMBER, rail: AMBER, railTitle: INK, tab: AMBER, tabType: INK },
  light:         { field: WHITE, dividerTitle: INK, number: main, statement: main, rule: main, rail: LIGHT, railTitle: main, railEdge: main, tab: main, tabType: WHITE },
  'deep-blue':   { field: deep, dividerTitle: WHITE, number: WHITE, statement: WHITE, rule: deep, rail: deep, railTitle: WHITE, tab: deep, tabType: WHITE },
  'light-amber': { field: WHITE, dividerTitle: INK, number: INK, numberDisc: AMBER, statement: deep, rule: AMBER, rail: LIGHT, railTitle: deep, railEdge: AMBER, tab: AMBER, tabType: INK },
})
const ROTATION = ['blue', 'amber', 'light', 'deep-blue', 'light-amber']

function probe() {
  const slide = document.querySelector('.stage > .slide.active')
  if (!slide) return null
  const cs = (el, pseudo) => (el ? getComputedStyle(el, pseudo) : null)
  const content = slide.querySelector(':scope > .slide-content')
  const head = content?.querySelector(':scope > .slide-head > h1')
  const firstP = content?.querySelector(':scope > p:not(.kicker)')
  const current = slide.querySelector('[data-mode-state="current"]')
  const poster = content?.querySelector('.tp.tp-poster:not(.tp-closing)')
  return {
    id: slide.dataset.id, lead: slide.dataset.lead ?? null, ctRail: slide.classList.contains('ct-rail-host'), layout: slide.dataset.layout, role: slide.dataset.role,
    titleLayout: slide.dataset.titleLayout ?? '', titleLook: slide.dataset.titleLook ?? '',
    background: cs(slide).backgroundColor, backgroundImage: cs(slide).backgroundImage,
    headColor: head ? cs(head).color : null, tabFill: head ? cs(head, '::after').backgroundColor : null,
    numberColor: content?.matches('[data-section-number]') ? cs(content, '::before').color : null,
    numberBackground: content?.matches('[data-section-number]') ? cs(content, '::before').backgroundColor : null,
    firstPColor: firstP ? cs(firstP).color : null, ruleFill: firstP ? cs(firstP, '::before').backgroundColor : null,
    currentFill: current ? cs(current).backgroundColor : null,
    currentLabel: current ? cs(current.querySelector('.fl-text, .fl-label, span, p') || current).color : null,
    keyword: firstP ? cs(firstP.querySelector('strong'))?.color : null,
    palette: slide.dataset.palette ?? '',
    disc: poster ? cs(poster, '::after').backgroundColor : null,
  }
}

const failures = []
async function section(name, fn) {
  try { await fn(); console.log(`  ok  ${name}`) } catch (error) { failures.push(`${name}: ${error?.message ?? error}`); console.error(`FAIL ${name}: ${error?.message ?? error}`) }
}

console.log('section colours (dom)')
const fixtureText = readFileSync(FIXTURE, 'utf8')

// ---- 1. the five leads -----------------------------------------------------------------------------------
for (const [palette, main, deep, keyword] of [
  ['', OCEAN, DEEP, null],
  ['forest', rgb('#0F766E'), rgb('#0A5650'), rgb('#0F766E')],
  ['slate', rgb('#334155'), rgb('#1E293B'), rgb('#AD4F08')],
]) await section(`1. ${palette || 'ocean'}: the five leads paint the divider, statements, rail, tab and disc as drawn`, async () => {
  // A statement promoted from its heading has no tab. Give the amber statement a separate title and body.
  const text = palette
    ? fixtureText.replace(/^title: .*$/m, line => `${line}\npalette: ${palette}`)
      .replace(/### [^\n]+\n\{statement\}\{id=sc2-statement\}\n/, '### How agents use tools\n{statement}{id=sc2-statement}\n\nAn agent is a model using **tools** in a **loop**.\n')
    : fixtureText
  const { path } = await compile(palette || 'default', text)
  const expected = expectedLeadColours(main, deep)
  const seen = new Map()
  const currents = []
  const coverage = await walkSlides(path, async (page) => {
    const state = await page.evaluate(probe)
    if (!state) return
    if (state.currentFill) currents.push(state)
    if (!seen.has(state.id)) seen.set(state.id, state)
  })
  assert.ok(coverage.complete, JSON.stringify(coverage.issues))
  const sectionIds = [...seen.values()].filter((s) => s.role === 'section-title').map((s) => s.id)
  assert.equal(sectionIds.length, 7, 'seven dividers (five in the rotation, two set by {section-colour=…})')
  const problems = []
  const want = (what, got, expected) => { if (got !== expected) problems.push(`${what}: ${got} (want ${expected})`) }
  const title = seen.get('deck-title')
  want('deck-title lead', title?.lead, 'blue')
  want('deck-title disc', title?.disc, main)
  for (const state of seen.values()) want(`${state.id} palette`, state.palette, palette)
  for (const [at, sectionId] of sectionIds.slice(0, 5).entries()) {
    const lead = ROTATION[at]
    const e = expected[lead]
    const k = at + 1
    const divider = seen.get(sectionId)
    want(`${sectionId} lead`, divider.lead, lead)
    want(`${sectionId} field`, divider.background, e.field)
    want(`${sectionId} title`, divider.headColor, e.dividerTitle)
    want(`${sectionId} number`, divider.numberColor, e.number)
    if (e.numberDisc) want(`${sectionId} number disc`, divider.numberBackground, e.numberDisc)
    const statement = seen.get(`sc${k}-statement`)
    want(`sc${k}-statement field`, statement?.background, e.field)
    want(`sc${k}-statement type`, statement?.firstPColor, e.statement)
    if (palette && lead === 'amber') want(`sc${k}-statement tab`, statement?.tabFill, palette === 'forest' ? deep : main)
    const light = seen.get(`sc${k}-light`)
    want(`sc${k}-light rule`, light?.ruleFill, e.rule)
    if (keyword) want(`sc${k}-light keyword`, light?.keyword, palette === 'forest' && lead === 'deep-blue' ? deep : keyword)
    want(`sc${k}-light tab`, light?.tabFill, e.tab)
    want(`sc${k}-light tab type`, light?.headColor, e.tabType)
    const rail = seen.get(`sc${k}-rail`)
    want(`sc${k}-rail title layout`, rail?.titleLayout, 'left')
    if (!rail?.backgroundImage?.startsWith(`linear-gradient(to right, ${e.rail} 0px`)) problems.push(`sc${k}-rail paint: ${rail?.backgroundImage}`)
    if (e.railEdge && !rail?.backgroundImage?.includes(`, ${e.railEdge} `)) problems.push(`sc${k}-rail edge: ${rail?.backgroundImage}`)
    want(`sc${k}-rail title`, rail?.headColor, e.railTitle)
    const reveal = seen.get(`sc${k}-reveal`)
    want(`sc${k}-reveal rail title`, reveal?.headColor, e.railTitle)
    const tab = seen.get(`sc${k}-tab`)
    want(`sc${k}-tab title look`, tab?.titleLook, 'tab')
    want(`sc${k}-tab fill`, tab?.tabFill, e.tab)
    want(`sc${k}-tab type`, tab?.headColor, e.tabType)
  }
  // a slide on its own ground ({bg=…}) keeps the stage's tint rail and a dark title; a kicker title on a field takes
  // the field's type colour (near-black on amber, Ocean on the light lead's white)
  const bg = seen.get('sc6-bg')
  want('sc6-bg lead', bg?.lead, 'amber')
  if (bg?.headColor === WHITE) problems.push(`sc6-bg title: ${bg?.headColor}`)
  if (bg?.backgroundImage?.includes(AMBER)) problems.push(`sc6-bg rail painted amber over its own ground: ${bg?.backgroundImage}`)
  want('sc6-kicker title', seen.get('sc6-kicker')?.headColor, INK)
  // beside the section's contents rail the title column comes after it, and the lead paints that column
  const ct = seen.get('sc6-ct')
  want('sc6-ct contents rail', ct?.ctRail, true)
  if (!ct?.backgroundImage?.startsWith('linear-gradient(to right, rgba(0, 0, 0, 0) 0px') || !ct.backgroundImage.includes(AMBER)) problems.push(`sc6-ct paint: ${ct?.backgroundImage}`)
  want('sc6-ct title', ct?.headColor, INK)
  want('sc7-kicker title', seen.get('sc7-kicker')?.headColor, main)
  // the current item of a reveal stays Ocean with a white label, whatever the section's lead (owner, S85/S86)
  for (const k of [1, 2, 3, 4, 5]) {
    const state = currents.find((s) => s.id === `sc${k}-reveal`)
    want(`sc${k}-reveal current fill`, state?.currentFill, main)
    want(`sc${k}-reveal current label`, state?.currentLabel, WHITE)
  }
  assert.deepEqual(problems, [])
})

// ---- 2. bold -------------------------------------------------------------------------------------------
await section('2. palette: bold leads every section in amber; a section’s own colour still wins', async () => {
  const { path } = await compile('bold', fixtureText.replace(/^title: .*$/m, (line) => `${line}\npalette: bold`))
  const dividers = new Map()
  const coverage = await walkSlides(path, async (page) => {
    const state = await page.evaluate(probe)
    if (state?.role === 'section-title' && !dividers.has(state.id)) dividers.set(state.id, state)
  })
  assert.ok(coverage.complete, JSON.stringify(coverage.issues))
  assert.equal(dividers.size, 7)
  // amber everywhere with no section-colours line; a section's own {section-colour=…} still wins (the last is light)
  const states = [...dividers.values()]
  for (const state of states.slice(0, 6)) {
    assert.equal(state.lead, 'amber', state.id)
    assert.equal(state.background, AMBER, state.id)
  }
  assert.equal(states[6].lead, 'light')
  assert.equal(states[6].background, WHITE)
})

// ---- 3. classic ------------------------------------------------------------------------------------------
await section('3. palette: classic carries no lead and its pixels are the same without the section-colours stylesheet', async () => {
  const classicText = fixtureText.replace(/^title: .*$/m, (line) => `${line}\npalette: classic`)
  const { path, html } = await compile('classic', classicText, { toggleSkin: true })
  assert.ok(!/<section class="slide"[^>]*data-lead=/.test(html), 'no classic slide carries data-lead')
  assert.ok(!/<section class="slide"[^>]*data-look=/.test(html), 'no classic slide carries data-look')
  const differing = []
  const coverage = await walkSlides(path, async (page, state) => {
    const settledShot = async (skinEnabled) => {
      await page.evaluate(async ({ media, skinEnabled }) => {
        const switchable = Array.from(document.querySelectorAll('style')).flatMap(style =>
          Array.from(style.sheet?.cssRules ?? []))
          .find(rule => rule instanceof CSSMediaRule && rule.cssRules[0]?.cssText.includes('--look-rail:'))
        if (!switchable) throw new Error('section colours media group is missing')
        switchable.media.mediaText = skinEnabled ? media : 'not all'
        await document.fonts.ready
        window.__autofitForTest()
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      }, { media: CLASSIC_SKIN_MEDIA, skinEnabled })
      // The deck's own counter, progress and controls are chrome.
      const png = await page.screenshot({
        animations: 'disabled', mask: [page.locator('main.deck > footer.footer, .progress, .deck-progress')]
      })
      return createHash('sha256').update(png).digest('hex')
    }
    // Compare the same fitted slide and reveal state so the first rail's paint cannot settle in just one walk.
    const withSkin = await settledShot(true)
    const withoutSkin = await settledShot(false)
    if (withSkin !== withoutSkin) differing.push(state.at)
  })
  assert.ok(coverage.complete, JSON.stringify(coverage.issues))
  assert.deepEqual(differing, [], 'classic states whose pixels change with the section-colours stylesheet')
})

if (failures.length) {
  console.error(`\nsection colours (dom): ${failures.length} failed\n${failures.join('\n')}`)
  process.exit(1)
}
console.log('section colours (dom): all passed')
process.exit(0)
