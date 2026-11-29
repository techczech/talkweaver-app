import { strict as assert } from 'node:assert'
import { buildPerSlideProjections } from '../compiler/scripts/lib/10-projections.mjs'
import { prepareSource } from '../compiler/scripts/lib/08-source-adapters.mjs'
import { iconSvg, normalizeIconOverrideKey } from '../compiler/scripts/lib/05-icons.mjs'
import { ensurePresenterTemplate } from './build-deck-styles.mjs'
import { openEditorHarness } from './editor-dom-harness.mjs'

const prices = '- €20 = 499 Kč\n- €100 = 2,499 Kč'
const cases = [
  { kind: 'chart', title: 'Co to stojí?', trigger: '{chart}', body: prices, shape: 'bars', orientation: 'horizontal' },
  { kind: 'barchart', trigger: '{barchart}', body: prices, shape: 'bars', orientation: 'horizontal' },
  { kind: 'barchart', trigger: '{barchart}{novalues}', body: prices, shape: 'bars', orientation: 'horizontal', showValues: false },
  { kind: 'chart', trigger: '{chart=pie}', body: prices, shape: 'pie' },
  { kind: 'linechart', body: '```linechart\n' + prices + '\n```', shape: 'line' },
  { kind: 'linechart', trigger: '{curve}', body: prices, shape: 'line' },
  { kind: 'chart', palette: 'classic', trigger: '{chart=bar}', body: prices, shape: 'bars', orientation: 'vertical' },
  { kind: 'piechart', palette: 'forest', body: '```piechart\n' + prices + '\n```', shape: 'pie' },
  { kind: 'mindmap', trigger: '{mindmap}', body: '- Models\n  - Drafting\n- Tools\n  - Terminal', shape: 'map',
    labels: ['Specimen', 'Models', 'Drafting', 'Tools', 'Terminal'] },
  { kind: 'mindmap', trigger: '{mindmap}', body: '- First\n- Second\n- Third', shape: 'map',
    labels: ['First', 'Second', 'Third'] },
  { kind: 'svg', body: '```svg\n<svg viewBox="0 0 100 100"><rect width="40" height="20"/><text x="2" y="14">Draft</text><text x="2" y="36">Publish</text></svg>\n```',
    shape: 'svg', labels: ['Draft', 'Publish'] },
  { kind: 'mermaid', body: '```mermaid\nflowchart LR\n  A[Draft] --> B[Publish]\n```',
    shape: 'mermaid', labels: ['Draft', 'Publish'] },
  { kind: 'trigger-table', trigger: '{table}', body: '- Label\n  - First\n  - Second\n- Value\n  - 10\n  - 20', shape: 'table',
    labels: ['Label', 'Value', 'First', '10', 'Second', '20'] },
  { kind: 'trigger-table', trigger: '{table}', body: '- Name {user}\n  - Alice {check}\n  - Bob: :check:\n  - Carol svgl:github\n  - Five{check}\n- Count\n  - 12\n  - <br>', shape: 'table',
    legacyIcons: true },
  { kind: 'gfm-table', body: '| Label | Value |\n| --- | ---: |\n| First | 10 |\n| Second | 20 |', shape: 'table',
    labels: ['Label', 'Value', 'First', '10', 'Second', '20'] }
]

cases.push({
  kind: 'gfm-table', trigger: '{table}{headers=both}', shape: 'table', rich: true,
  body: '| Kitchen | {icon=flame!} Hot meals | Open |\n| :--- | :---: | ---: |\n| Riverside Hall {mark=row} | {icon=check} | **Monday** |\n| Old Library {user} | {icon=x} |  |',
})

const layoutOnly = [
  { trigger: '{stats}', body: '- 10 · Draft\n- 20 · Publish', selector: '.stat-label' },
  { trigger: '{timeline}', body: '- 2020: Draft\n- 2021: Publish', selector: '.tl-body' },
  { trigger: '{conceptmap}', body: '- Draft - precedes - Publish', selector: '.conceptmap svg text' },
  { trigger: '{iconrow}', body: '- Draft {icon=pencil}\n- Publish {icon=upload}', selector: '.ir-label' },
  { trigger: '{curve=sigmoid}', body: '- Draft · 10%\n- Publish · 90%', selector: '.sigmoid-label' }
]

const selectors = {
  bars: '.chart-bar', pie: '.chart-legend > li', line: '.chart-dot', map: '.markmap-node foreignObject',
  svg: 'svg text', mermaid: '.node .label', table: 'tbody tr'
}

function structure(root, { shape, preview }) {
  const all = selector => [...root.querySelectorAll(selector)]
  const texts = selector => all(selector).map(el => el.textContent.trim())
  const css = el => getComputedStyle(el)
  if (shape === 'bars') {
    return {
      orientation: css(root.querySelector('.chart-col-plot')).flexDirection === 'row' ? 'horizontal' : 'vertical',
      count: all('.chart-bar').length,
      labels: texts('.chart-label'),
      values: texts('.chart-val'),
      valuesShown: all('.chart-val').every(el => css(el).display !== 'none'),
      colours: all('.chart-bar').map(el => [css(el).backgroundColor, css(el).opacity])
    }
  }
  if (shape === 'pie') {
    const slices = all('.chart-pie svg > :is(path, circle)')
    return { count: slices.length, labels: texts('.chart-leg-label'), values: texts('.chart-leg-val'),
      colours: slices.map(el => css(el).fill) }
  }
  if (shape === 'line') {
    const dots = all('.chart-dot')
    return { count: dots.length, labels: texts('.chart-label-svg'), values: texts('.chart-val-svg'),
      colours: dots.map(el => css(el).fill), baseline: css(root.querySelector('.chart-baseline')).stroke }
  }
  if (shape === 'map') {
    // Markmap paints children before their parent. The tree paths carry the authored order.
    const nodes = all('.markmap-node').sort((a, b) => a.dataset.path.localeCompare(b.dataset.path, 'en', { numeric: true }))
    return { count: nodes.length, paths: nodes.map(el => el.dataset.path),
      labels: nodes.map(el => el.querySelector('foreignObject')?.textContent.trim()),
      colours: nodes.map(el => css(el.querySelector('line')).stroke) }
  }
  if (shape === 'table') {
    const rows = all(preview ? 'table.tge tr' : 'table.slide-table tr')
    return { count: rows.length, labels: rows.flatMap(row => [...row.cells].map(cell =>
      (preview ? cell.querySelector('textarea').value : cell.textContent).trim())) }
  }
  if (shape === 'mermaid') {
    const nodes = all('svg .node .label')
    const [start, end] = nodes.map(el => el.getBoundingClientRect())
    return { count: nodes.length, labels: texts('svg .node .label'),
      direction: end.x > start.x && Math.abs(end.y - start.y) < end.x - start.x ? 'right' : 'down' }
  }
  return { count: all('svg text').length, labels: texts('svg text'), rectangles: all('svg rect').length }
}

await ensurePresenterTemplate()
const h = await openEditorHarness({ appCsp: true })
try {
  await h.page.exposeFunction('renderTableIcon', key => iconSvg(normalizeIconOverrideKey(key) ?? ''))
  await h.page.evaluate(() => { window.tw.icons.svg = window.renderTableIcon })
  const deck = await h.page.context().browser().newPage({ viewport: { width: 1280, height: 720 } })
  await deck.route(/^https?:/, route => route.abort())
  for (const { kind, title = 'Specimen', trigger, body, palette, shape, orientation, labels, selector, rich, legacyIcons, showValues = true } of [...cases, ...layoutOnly]) {
    const preface = `---\noutline_version: 2\nauto_title_slide: false\nauto_thanks_slide: false\n${palette ? `palette: ${palette}\n` : ''}---\n# Talk\n## Section\n\n`
    const heading = `### ${title}\n{id=specimen} ${trigger ?? ''}\n\n`
    const outline = preface + heading + body + '\n'
    const model = await prepareSource('object-editor-parity-fixture.md', outline, 'Talk')
    await deck.setContent(model.fullHtml)
    await deck.evaluate(() => { location.hash = 'specimen' })
    const slide = deck.locator('section.slide.active[data-id="specimen"]')
    await slide.locator(selector ?? selectors[shape]).first().waitFor()
    await h.mount(preface + heading + '|' + body + '\n', 'plain', { from: preface.length, to: outline.length - 1 }, buildPerSlideProjections(model, 'fixture'))
    if (selector) {
      const labels = await slide.locator(selector).allTextContents()
      assert.ok(labels.some(label => label.includes('Draft')) && labels.some(label => label.includes('Publish')), trigger)
      assert.equal(await h.page.locator('[data-slide-text-object], .oe').count(), 0, trigger + ' has no object editor')
      console.log('PASS ' + trigger + ' renders in the slide and has no inline editor')
      continue
    }
    if (shape === 'map') await slide.locator('.mindmap-mm[data-mm-painted]').waitFor()
    if (legacyIcons) {
      const card = h.page.locator('[data-slide-text-object="trigger-table"] table.slide-table')
      const table = slide.locator('table.slide-table')
      await card.locator('[data-table-icon="svgl:github"] svg').waitFor()
      const cells = node => [...node.querySelectorAll('th, td')].map(cell => [
        cell.textContent.trim(), cell.querySelector('[data-table-icon]')?.dataset.tableIcon ?? null, cell.className
      ])
      const painted = await table.evaluate(cells)
      assert.deepEqual(await card.evaluate(cells), painted)
      assert.deepEqual(painted[0], ['Name', 'user', 'table-align-left'])
      assert.deepEqual(painted[2], ['Alice', 'check', 'table-align-left'])
      assert.deepEqual(painted[3], ['12', null, 'table-align-right num'])
      assert.deepEqual(painted[4], ['Bob:', 'check', 'table-align-left'])
      assert.deepEqual(painted[6], ['Carol', 'svgl:github', 'table-align-left'])
      assert.deepEqual(painted[8], ['Five', 'check', 'table-align-left'])
      await h.page.locator('[data-slide-text-object="trigger-table"]').getByRole('button', { name: 'Edit table' }).click()
      const alice = h.page.locator('.oe textarea[data-row="1"][data-column="0"]')
      await alice.focus()
      assert.equal(await h.page.evaluate(() => window.cmd.tableCell().pendingIcon), 'check')
      assert.equal(await alice.evaluate(async area => {
        const pending = window.cmd.tableCell().apply({ type: 'format', style: 'bold' })
        area.value = 'New draft'
        area.dispatchEvent(new Event('input'))
        return pending
      }), false, 'a command waiting on icon lookup refuses a changed draft')
      assert.equal(await alice.inputValue(), 'New draft')
      assert.equal(await h.page.evaluate(() => window.view().state.doc.toString()), outline)
      await alice.fill('Alice {check}')
      assert.equal(await h.page.evaluate(() => window.cmd.tableCell().apply({ type: 'format', style: 'bold' })), true)
      assert.match(await h.page.evaluate(() => window.view().state.doc.toString()), /\{icon=check\} \*\*Alice\*\*/)
      assert.equal(await h.page.evaluate(() => window.depth()), 1)
      await alice.press('ControlOrMeta+z')
      assert.equal(await h.page.evaluate(() => window.view().state.doc.toString()), outline)
      await alice.focus()
      assert.equal(await h.page.evaluate(() => window.cmd.tableCell().apply({ type: 'align', alignment: 'center' })), true)
      const converted = await h.page.evaluate(() => window.view().state.doc.toString())
      assert.match(converted, /\| :---: \| ---: \|/)
      assert.match(converted, /\| Name \{icon=user\} \| Count \|/)
      assert.match(converted, /\| Five \{icon=check\} \|/)
      assert.match(converted, /\| Carol \{icon=svgl:github\} \|/)
      console.log('PASS legacy table icon spellings render in both views, survive formatting and convert to explicit pipe syntax')
      continue
    }
    if (rich) {
      const table = slide.locator('table.slide-table')
      assert.match(await table.textContent(), /Old Library \{user\}/, 'pipe tables preserve bare braces')
      assert.equal(await table.locator('th[scope="col"]').count(), 3, 'top row is a header')
      assert.equal(await table.locator('th[scope="row"]').count(), 2, 'first column is a header')
      const cardTable = h.page.locator('[data-slide-text-object="gfm-table"] table.slide-table')
      await cardTable.locator('[data-icon-cross]').waitFor()
      const signature = node => [...node.rows].map(row => [...row.cells].map(cell => ({
        tag: cell.tagName, scope: cell.getAttribute('scope'), class: cell.className, text: cell.textContent,
        emphasis: !!cell.querySelector('strong'), cross: !!cell.querySelector('[data-icon-cross]'),
        icon: !!cell.querySelector('svg'), empty: !!cell.querySelector('.table-empty'),
        align: getComputedStyle(cell).textAlign,
      })))
      assert.deepEqual(await cardTable.evaluate(signature), await table.evaluate(signature), 'Slide text and slide use the same cells')
      const preview = await deck.context().browser().newPage()
      await preview.route(/^https?:/, route => route.abort())
      const panel = await prepareSource('object-editor-parity-fixture.md', outline, 'Talk', undefined, undefined,
        { authoringSlide: { slideId: 'specimen', contextual: true } })
      assert(panel, 'the panel uses the authoring preview compiler for this slide')
      await preview.setContent(panel.fullHtml)
      assert.deepEqual(await preview.locator('table.slide-table').evaluate(signature), await cardTable.evaluate(signature), 'panel preview and Slide text use the same cells')
      await preview.close()
      const card = h.page.locator('[data-slide-text-object="gfm-table"]')
      await card.getByRole('button', { name: 'Edit table' }).click()
      const chosen = h.page.locator('.tge [data-row="1"][data-column="2"]')
      await chosen.focus()
      assert.equal(await h.page.evaluate(() => window.cmd.tableCell().apply({ type: 'icon', key: 'check' })), true)
      await chosen.waitFor()
      assert.equal(await h.page.evaluate(() => window.depth()), 1, 'one cell command creates one Undo step')
      assert.match(await h.page.evaluate(() => window.view().state.doc.toString()), /\{icon=check\} \*\*Monday\*\*/)
      await chosen.press('ControlOrMeta+z')
      assert.equal(await h.page.evaluate(() => window.view().state.doc.toString()), outline)
      console.log('PASS rich table: Slide text, authoring preview, slide and keyboard Undo')
      continue
    }
    const expected = await slide.evaluate(structure, { shape, preview: false })
    assert.equal(expected.count, shape === 'table' ? 3 : (labels?.length ?? 2), kind)
    if (orientation) assert.equal(expected.orientation, orientation, kind)
    if (shape === 'bars') assert.equal(expected.valuesShown, showValues, kind)
    if (labels) assert.deepEqual(expected.labels, labels, kind)
    else {
      assert.deepEqual(expected.labels, ['€20', '€100'], kind)
      assert.deepEqual(expected.values, shape === 'pie' ? ['499 Kč · 17%', '2,499 Kč · 83%'] : ['499 Kč', '2,499 Kč'], kind)
    }

    const card = h.page.locator(`[data-slide-text-object="${kind}"]`)
    await card.getByRole('button', { name: /^Edit / }).click()
    const editor = h.page.locator('.oe')
    await editor.locator(shape === 'table' ? 'table.tge tr' : selectors[shape]).first().waitFor()
    assert.deepEqual(await editor.evaluate(structure, { shape, preview: true }), expected, `${kind} ${palette ?? ''} slide vs Editor tab`)
    if (kind === 'chart' && trigger === '{chart}') {
      assert.equal(await editor.evaluate(() => {
        const outside = document.createElement('div')
        outside.className = 'chart-col-plot'
        document.body.append(outside)
        const display = getComputedStyle(outside).display
        outside.remove()
        return display
      }), 'block', 'deck chart rules are confined to the preview')
    }
    assert.deepEqual(await h.page.evaluate(() => [window.view().state.doc.toString(), window.writes, window.previewReads]), [outline, [], []])
    if (kind === 'trigger-table') {
      const first = editor.locator('textarea[data-row="0"][data-column="0"]')
      await first.focus()
      assert.equal(await h.page.evaluate(() => window.cmd.tableCell().apply({ type: 'align', alignment: 'center' })), true)
      await first.waitFor()
      assert.match(await h.page.evaluate(() => window.view().state.doc.toString()), /\| :---: \| ---: \|/)
      await first.press('ControlOrMeta+z')
      assert.equal(await h.page.evaluate(() => window.view().state.doc.toString()), outline)
    }
    console.log(`PASS ${kind} ${trigger ?? 'fenced/pipe'} ${palette ?? 'Ocean'}`)
  }
  assert.deepEqual(h.errors, [])
} finally {
  await h.close()
}
