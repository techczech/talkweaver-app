import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { prepareSource } from '../compiler/scripts/lib/08-source-adapters.mjs'
import { measureLayoutPreview } from '../src/shared/layout-preview-measurement.ts'
import { previewListLayout } from '../src/shared/layout-verbs.ts'
import { classifyListLayout, listLayoutCandidates } from '../src/shared/list-layout-suggestions.ts'
import { markSlidePreviewHtml } from '../src/shared/slide-preview.ts'

const outline = `---
title: Compiler layout suggestions fixture
auto_title_slide: false
auto_thanks_slide: false
---

## Two groups

### Oracle and tool user
{contrast}{id=example}

- Oracle
  - What is the answer?
  - Works from memory
  - Gives you text
- Tool user
  - Find out, and show me how
  - Works on your files and sources
  - Gives you data, code and a record
`

const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' })
  await page.route('**/*', route => route.abort())
  const measure = async (candidate) => {
    const text = previewListLayout(outline, 'example', candidate)
    const model = await prepareSource('layout-suggestions-fixture.md', text, 'Layout suggestions')
    await page.setContent(markSlidePreviewHtml(model.fullHtml), { waitUntil: 'domcontentloaded' })
    const { words, ...check } = candidate.check
    const evidence = await page.evaluate(`(async () => {
      await document.fonts.ready;
      document.querySelectorAll('#stage .slide').forEach(slide => {
        slide.classList.toggle('active', slide.dataset.id === 'example');
      });
      window.__autofitForTest?.();
      return (${measureLayoutPreview.toString()})(${JSON.stringify(check)});
    })()`)
    return classifyListLayout(candidate, evidence, model.warnings.filter(warning => warning.split(':')[1] === 'example'))
  }

  const candidates = listLayoutCandidates(outline, 'example')
  assert.ok(!candidates.some(candidate => candidate.label === 'Title at the side'))
  const tint = candidates.find(candidate => candidate.label === 'Contrast, tinted')
  assert.deepEqual(await measure(tint), { kind: 'fits-as-is' })
  const grid = candidates.find(candidate => candidate.layout === 'grid')
  assert.match(classifyListLayout(grid).reason, /leave out the points/)
  // Bypass the shape refusal in this probe so the real compiled drawing must catch the loss too.
  const result = await measure({ ...grid, reason: undefined })
  assert.equal(result.kind, 'not-offered')
  assert.match(result.reason, /leave out/)
  // The box and row variants must both hold a useful bottom inset and a
  // visible title in the rail, even in the more compact six-item drawing.
  const names = ['GitHub', 'Google Calendar', 'Cloudflare', 'Gmail', 'Slack', 'Discord']
  for (const form of ['list', 'boxes']) {
    for (const count of [5, 6]) {
      const text = outline.split('## Two groups')[0] +
        `### Tools for the workshop {id=example logolist iconlist=${form} title=side}\n\n` +
        names.slice(0, count).map(name => '- ' + name).join('\n') + '\n- \n'
      const model = await prepareSource('list-fit-fixture.md', text, 'List fit fixture')
      await page.setContent(markSlidePreviewHtml(model.fullHtml), { waitUntil: 'load' })
      const metrics = await page.evaluate(async () => {
        await document.fonts.ready
        window.__autofitForTest?.()
        const slide = document.querySelector('.slide.active[data-id="example"]')
        const list = slide.querySelector('.feature-list')
        const rows = [...list.querySelectorAll(':scope > li')]
        const title = slide.querySelector('.slide-head > h1:not(.sr-only)')
        const stage = slide.getBoundingClientRect()
        const heading = title?.getBoundingClientRect()
        const body = list.getBoundingClientRect()
        return {
          rail: slide.dataset.titleLayout,
          look: slide.dataset.look,
          form: list.classList.contains('fl-cards') ? 'boxes' : 'list',
          stray: [...slide.querySelectorAll('.content-p')].some(block => block.textContent.trim() === '-'),
          rows: rows.length,
          bottom: Math.min(...rows.map(row => stage.bottom - row.getBoundingClientRect().bottom)),
          titleInRail: !!heading && heading.width > 0 && heading.height > 0 &&
            heading.left >= stage.left && heading.right < body.left &&
            heading.top >= stage.top && heading.bottom <= stage.bottom,
          gap: parseFloat(getComputedStyle(list).rowGap),
          scale: Number(list.closest('.slide-content').style.getPropertyValue('--list-item-scale')) || 1
        }
      })
      assert.equal(metrics.rail, 'left')
      assert.equal(metrics.look, 'ocean', 'keeps the authored drawing without falling back')
      assert.equal(metrics.form, form)
      assert.equal(metrics.stray, false)
      assert.equal(metrics.rows, count)
      assert.ok(metrics.bottom >= 60, `${form}, ${count} rows: ${JSON.stringify(metrics)}`)
      assert.ok(metrics.titleInRail, `${form}, ${count} rows: title stays within the rail`)
      if (form === 'boxes') {
        assert.ok(metrics.gap < 12, 'the side boxes spend their inter-item gap')
        assert.equal(metrics.scale < 1, count === 6, 'the boxes only shrink when the gap step is insufficient')
      }
    }
  }
  const captionFit = await page.evaluate(() => {
    const row = document.querySelector('.slide.active .feature-list > li')
    const caption = document.createElement('figcaption')
    caption.textContent = 'A caption can extend beyond the row that contains it.'
    caption.style.cssText = 'position:absolute;inset:1800px auto auto 0'
    row.append(caption)
    window.__autofitForTest?.()
    return row.closest('.slide-content').dataset.listFit
  })
  assert.equal(captionFit, 'too-long', 'a caption that overhangs the fixed list is counted')

  const requireListMargin = async (heading, points, expected) => {
    const text = outline.split('## Two groups')[0] + `### ${heading}\n\n${points.join('\n')}\n`
    const model = await prepareSource('list-margin-fixture.md', text, 'List margin fixture')
    await page.setContent(markSlidePreviewHtml(model.fullHtml), { waitUntil: 'load' })
    const evidence = await page.evaluate(async (linkAddress) => {
      await document.fonts.ready
      window.__autofitForTest?.()
      const slide = document.querySelector('.slide.active[data-id="example"]')
      const content = slide.querySelector('.slide-content')
      const list = content.querySelector('.feature-list')
      const rows = [...list.querySelectorAll('li')]
      const stage = slide.getBoundingClientRect()
      const scale = stage.width / slide.offsetWidth
      const stagePadding = parseFloat(getComputedStyle(slide).paddingBottom)
      const contentPadding = parseFloat(getComputedStyle(content).paddingBottom)
      const link = [...list.querySelectorAll('.link-url')].find(anchor => anchor.getAttribute('href') === linkAddress)
      return {
        layout: slide.dataset.layout,
        address: link ? { length: link.textContent.length, title: link.title, label: link.getAttribute('aria-label') } : null,
        look: slide.dataset.look,
        placement: slide.dataset.titleLayout,
        boxes: list.classList.contains('fl-cards'),
        rowDisplay: getComputedStyle(rows[0]).display,
        rows: rows.length,
        clearance: Math.min(...rows.map(row => (stage.bottom - row.getBoundingClientRect().bottom) / scale)),
        expectedMargin: Math.max(slide.offsetWidth * 0.035, stagePadding + contentPadding)
      }
    }, expected.link ?? null)
    assert.equal(evidence.layout, expected.layout)
    assert.equal(evidence.look, 'ocean')
    assert.equal(evidence.placement, expected.placement)
    assert.equal(evidence.boxes, expected.boxes)
    if (expected.boxes) assert.equal(evidence.rowDisplay, 'grid', 'side-title boxes use the row treatment')
    assert.equal(evidence.rows, expected.rows)
    if (expected.link) {
      assert.equal(evidence.address?.title, expected.link)
      assert.equal(evidence.address?.label, expected.link)
      assert.ok(evidence.address.length <= 64, 'the visible label must fit while the link keeps its full destination')
    }
    assert.ok(evidence.clearance >= evidence.expectedMargin - 1.5, `${heading}: ${JSON.stringify(evidence)}`)
  }
  await requireListMargin('Prepare the reading room {id=example iconlist iconlist=boxes title=side}', [
    '- Arrange the chairs {chair}',
    '- Lay out the handouts {book-open}',
    '  - Leave a copy on each chair for the morning group',
  ], { layout: 'list', placement: 'left', boxes: true, rows: 3 })

  const longAddress = 'https://docs.example.org/workshops/' + 'reading-material/'.repeat(6) + '?part=2'
  await requireListMargin('Workshop resources {id=example links title=side}', [
    'Use these public reference pages to check the details before you organise the next practice session.',
    '',
    '### Material for the exercise {id=source statement}',
    '',
    '[Introductory checklist for facilitators](https://docs.example.org/getting-started/planning-checklist)',
    '[Maps](https://docs.example.org/maps)',
    '[Meeting notes](https://docs.example.org/notes)',
    '[Full reading pack](' + longAddress + ')',
    '[Index](https://docs.example.org/index)',
  ], { layout: 'links', placement: 'left', boxes: false, rows: 5, link: longAddress })

  console.log('The compiled Contrast preview keeps every word. The compiled Grid preview drops nested points and is refused. Five and six logos fit in both side-title treatments. The short box stack and link index clear their bottom margins.')
} finally {
  await browser.close()
}
