import assert from 'node:assert/strict'
import { stat, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { Transformer } from 'markmap-lib'
import { prepareSource } from '../compiler/scripts/lib/08-source-adapters.mjs'
import { extractSlides, extractStyles } from '../compiler/scripts/lib/04-html-extraction.mjs'
import { buildShareHtml } from '../compiler/scripts/lib/09-output-builders.mjs'
import { displayWebAddress } from '../compiler/scripts/lib/address-display.mjs'
import { mindmapWithLinks } from '../compiler/scripts/lib/mindmap-renderer.mjs'
import { renderInline } from '../compiler/scripts/lib/00-inline-render.mjs'
import { copyLink, linkCopyMessage } from '../src/renderer/src/lib/copy-link.ts'

const href = 'https://docs.example.org:8443/resource/?a=1&b=2#part'
const qr = 'https://handouts.fyi/workshop/'
const longQr = 'https://www.handouts.fyi:8443/workshop/' + 'material/'.repeat(14) + '?part=2'
const url = href
const img = '![Image](asset.svg "Caption ' + url + '")'
const paragraph = 'Read ' + url
const bullet = '- Read ' + url
const named = '[Further reading](' + url + ')'
const rawCases = [
  ['stmt-list', '{stmt-list}', paragraph + '\n\n- One supporting point', '.stmt-list'],
  ['timeline-visual', '{timeline-visual}', '- 2024: Started\n- 2025: Ended\n\n' + paragraph, '.slide-content'],
  ['links', '{links}', named, '.link-url, .feature-list'],
  ['statement', '{statement}', paragraph, '.statement, .content-p'],
  ['list', '{list}', bullet, 'li'],
  ['icons', '{iconlist}', bullet, 'li'],
  ['numbered', '{numbered}', '1. Read ' + url, 'li'],
  ['quote', '{quote form=plain}', '> ' + paragraph + '\n\n— Source', 'blockquote'],
  ['cards', '{cards}', '- Card one\n  ' + bullet + '\n- Card two\n  - Another point', '.card'],
  ['carousel', '{carousel}', '#### First\n\n' + paragraph + '\n\n#### Second\n\nOther content', '.carousel-subslide'],
  ['compare', '{compare}', '#### Left\n\n' + paragraph + '\n\n#### Right\n\nOther content', '.compare-half'],
  ['contrast', '{contrast}', '- ' + named + ' / Other strategy', '.contrast-grid, .vs-row'],
  ['columns', '{2col}', '#### First\n\n' + bullet + '\n\n#### Second\n\n- Another', '.columns-grid .col'],
  ['grid', '{grid}{blocks:2x2}', bullet + '\n- Another role', '.tile-grid'],
  ['media', '{media}', img, 'figcaption'],
  ['copy-visual', '{copy-visual}', '![](asset.svg)\n\n' + paragraph, '.slide-content'],
  ['list-visual', '{list}{list-visual}', '![](asset.svg)\n\n' + bullet, '.slide-content'],
  ['image-claim', '{image-claim}', '![](asset.svg)\n\n' + bullet, '.evidence-layout'],
  ['image-grid', '{image-grid}', img + '\n\n![Another](asset.svg)', '.ig-cell'],
  ['image-quote', '{image-quote}', '![](asset.svg)\n\n> ' + paragraph, 'blockquote'],
  ['cta', '{cta-screenshots}', '![](asset.svg)\n\n' + bullet, '.cta-layout'],
  ['timeline', '{timeline}', '- 2024: ' + named + '\n- 2025: Arrived', '.timeline'],
  ['timetable', '{timetable}', '- 09:00 · ' + named + '\n- 10:00 · Another', '.timetable'],
  ['stats', '{stats}', '- 10: Read ' + url, '.stat'],
  ['bar', '{barchart}', '- ' + named + ': 10\n- Other: 20', '.chart-col'],
  ['pie', '{piechart}', '- ' + named + ': 10\n- Other: 20', '.chart-leg-label'],
  ['line', '{linechart}', '- ' + named + ': 10\n- Other: 20', '.chart-label-svg'],
  ['sigmoid', '{sigmoid}', '- ' + named + ': 10\n- Other: 90', '.sigmoid-label'],
  ['table', '{table}', '| Link | Notes |\n| --- | --- |\n| ' + named + ' | Other |', 'td'],
  ['flow', '{flow}', bullet + '\n- Another', '.flow-node'],
  ['pyramid', '{pyramid}', bullet + '\n- Another', '.pyr-tier'],
  ['org', '{orgchart}', '- Root\n  ' + bullet, '.org-box'],
  ['smartart', '{smartart}', '- First\n  ' + bullet + '\n- Another', '.smartart-node'],
  ['concept', '{conceptmap}', '- Model -relates to- ' + named, '.cm-node'],
  ['process', '{process}', bullet + '\n- Another', '.proc-step'],
  ['steps', '{steps}', bullet + '\n- Another', '.step-col'],
  ['cycle', '{cycle}', bullet + '\n- Another', '.cycle-node'],
  ['equation', '{equation}', bullet + '\n- Second\n- Result', '.eq-term'],
  ['system-map', '{system-map}', bullet + '\n- Another', '.system-sat, .system-centre'],
  ['iconrow', '{iconrow}', bullet + '\n- Another', '.ir-item'],
  ['action', '', '[Action: Further reading → ' + url + ']', '.slide-actions'],
  ['trace', '{trace}', '```trace\nUser: ' + paragraph + '\nModel: Understood\n```', '.trace'],
  ['chat', '{chat}', '```chat\nuser: ' + paragraph + '\nbot: Understood\n```', '.sim-user'],
  ['chat-lanes', '{chat-lanes}', '```chat\nuser: ' + paragraph + '\nbot: Understood\n```', '.sim-user'],
  ['terminal', '{terminal}', '```terminal\n$ find-docs\ndocs.example.org data.db app.py\n' + url + '\n```', '.sim-out'],
  ['terminal-agent', '{terminal-agent}', '```chat\nuser: ' + paragraph + '\nbot: Understood\n```', '.sim-promptbox'],
  ['title', '{title}', paragraph, '.tp-body, .tp-sub'],
  ['closing', '{closing}', paragraph, '.tp-body, .tp-cta'],
]

const md = [
  '---', 'title: Handout link fixtures', `handout_url: ${longQr}`, '---', '', '## Fixtures',
  '### Public links {id=links-and-qr}', '', 'Join the session at https://handouts.fyi/workshop/', '', '[QR: ' + qr + ']', '',
  '### Long resource {id=long-resource}', '', '[Workshop resource](' + longQr + ')', '',
  ...rawCases.flatMap(([id, trigger, text]) => [`### Case ${id} {id=link-${id}}`, trigger, '', text, '']),
  '## Section ' + named + ' {id=links-section}', '{role=section-title}', '',
  '### Subsection ' + named + ' {id=links-subsection}', '{sub}', '',
  '#### Codes ' + named + ' {id=links-code}', '{code}{titletop}', '', '```js', 'const foo = 1', '```', '',
  '### Bare addresses {id=fuzzy-links}', '', 'Try www.example.org/start/, handouts.fyi/workshop/ or teach@example.edu.', '',
  '### Bare QR address {id=fuzzy-qr}', '', '[QR: handouts.fyi/workshop/]', '',
  '### Long QR address {id=long-qr}', '', '[QR: ' + longQr + ']', '',
  '### Runtime mind map {id=link-mindmap}', '{mindmap}', '', '- Root', '  - ' + url, '',
].join('\n')

function checkLink(link, expectedHref, label) {
  assert(link, label + ': missing anchor')
  assert.equal(link.getAttribute('href'), expectedHref, label + ': unchanged target')
  assert.equal(link.getAttribute('target'), '_blank', label + ': opens another tab')
  assert.equal(link.getAttribute('rel'), 'noopener noreferrer', label + ': isolates the opened page')
}

const punctuation = JSDOM.fragment(renderInline('Read https://example.org/query?q="two" and **visit docs.example.org/guide**.'))
checkLink(punctuation.querySelector('a'), 'https://example.org/query?q="two"', 'quotes in an existing destination')
checkLink(punctuation.querySelector('strong a'), 'https://docs.example.org/guide', 'a bare domain within a bold phrase')
assert.equal(punctuation.querySelector('strong').textContent, 'visit docs.example.org/guide')
for (const [marker, mark] of [['*', 'em'], ['**', 'strong'], ['_', 'em'], ['__', 'strong'], ['==', 'mark'], ['~~', 's'], ['++', 'u']]) {
  const input = `${marker}See https://example.org/guide/${marker}.`
  checkLink(JSDOM.fragment(renderInline(input)).querySelector(`${mark} a`), 'https://example.org/guide/', input)
}
const falseDomains = 'data.db app.py voices.py main.rs lib.so Socket.io ASP.NET the end.So we 2020.In stuff src/foo.pl'
assert.equal(JSDOM.fragment(renderInline(falseDomains)).querySelectorAll('a').length, 0)
const mixed = JSDOM.fragment(renderInline('<kbd>K</kbd> at docs.example.org or mailto:help@example.org'))
assert.equal(mixed.querySelector('kbd')?.textContent, 'K')
checkLink(mixed.querySelector('a[href="mailto:help@example.org"]'), 'mailto:help@example.org', 'written mailto')
assert.equal(mixed.querySelector('a[href="mailto:help@example.org"]').textContent, 'help@example.org')
const sentence = JSDOM.fragment(renderInline('Choose https://example.org/path?’)'))
checkLink(sentence.querySelector('a'), 'https://example.org/path', 'closing sentence punctuation')
assert.equal(sentence.textContent, 'Choose example.org/path?’)')
const quoted = JSDOM.fragment(renderInline("Read 'https://example.org/teacher's'."))
checkLink(quoted.querySelector('a'), "https://example.org/teacher's", 'quoted address with a path apostrophe')
assert.equal(quoted.textContent, "Read 'example.org/teacher's'.")

const directory = await mkdtemp(join(tmpdir(), 'tw-handout-links-'))
try {
  const path = join(directory, 'fixture-outline.md')
  await writeFile(path, md)
  await writeFile(join(directory, 'asset.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="navy"/></svg>')
  const model = await prepareSource(path, md, null, await stat(path))
  const slides = extractSlides(model.fullHtml)
  const styles = extractStyles(model.fullHtml)
  const base = { title: 'Handout link fixtures', slug: 'handout-link-fixtures', includeNotes: false, license: null, slides, styles }
  const outputs = {
    handout: buildShareHtml(base),
    live: buildShareHtml({ ...base, workerBaseUrl: 'https://live.example.test', home: { slidesHref: 'slides.html', url: qr } }),
    venue: buildShareHtml({ ...base, workerBaseUrl: 'https://live.example.test', venue: true, venueUrl: qr }),
  }
  for (const [surface, html] of Object.entries(outputs)) {
    const doc = new JSDOM(html).window.document
    const stageAddress = [...doc.querySelectorAll('section.slide[data-id="link-links"] .link-url')]
      .find(link => link.getAttribute('href') === longQr)
    checkLink(stageAddress, longQr, surface + '/long stage link')
    assert.equal(stageAddress.textContent, displayWebAddress(longQr, 64))
    assert.match(stageAddress.textContent, /….*\?part=2$/)
    assert.equal(stageAddress.title, longQr)
    assert.equal(stageAddress.getAttribute('aria-label'), longQr)
    for (const [id, , , container] of rawCases) {
      const slide = doc.querySelector(`section.slide[data-id="link-${id}"]`)
      const link = [...(slide?.querySelectorAll('a[href]') ?? [])].find(a => a.getAttribute('href') === href && a.closest(container))
      checkLink(link, href, `${surface}/${id}`)
    }
    for (const id of ['links-section', 'links-subsection', 'links-code']) {
      checkLink(doc.querySelector(`section.slide[data-id="${id}"] a`), href, surface + '/' + id)
    }
    const links = doc.querySelector('section.slide[data-id="links-and-qr"]')
    const terminal = doc.querySelector('section.slide[data-id="link-terminal"]')
    assert.equal(terminal.querySelectorAll('.sim-out a').length, 1, surface + '/only explicit terminal links')
    assert.match(terminal.textContent, /docs\.example\.org data\.db app\.py/)
    checkLink(doc.querySelector('section.slide[data-id="fuzzy-qr"] .qr-caption a'), qr, surface + '/bare QR caption')
    const longCaption = doc.querySelector('section.slide[data-id="long-qr"] .qr-caption a')
    checkLink(longCaption, longQr, surface + '/long QR caption')
    assert.equal(longCaption.textContent, displayWebAddress(longQr, 64))
    assert.match(longCaption.textContent, /….*\?part=2$/)
    for (const id of ['deck-title', 'deck-thanks']) {
      const caption = doc.querySelector(`section.slide[data-id="${id}"] .qr-caption a`)
      checkLink(caption, longQr, `${surface}/${id} automatic QR caption`)
      assert.equal(caption.textContent, 'handouts.fyi:8443')
      assert.equal(caption.title, longQr)
      assert.equal(caption.getAttribute('aria-label'), longQr)
      assert.equal(caption.closest('figure').querySelector('.qr-code').dataset.qrUrl, longQr)
    }
    for (const container of ['.content-p', '.qr-caption']) {
      const link = links.querySelector(container + ' a')
      checkLink(link, qr, `${surface}/${container}`)
      assert.equal(link.textContent, 'handouts.fyi/workshop')
    }
    const fuzzy = doc.querySelector('section.slide[data-id="fuzzy-links"]')
    for (const href of ['https://www.example.org/start/', qr, 'mailto:teach@example.edu']) {
      checkLink([...fuzzy.querySelectorAll('a')].find(a => a.getAttribute('href') === href), href, surface + '/autolink')
    }
    console.log(`PASS ${surface}: ${rawCases.length} layout bodies, ordinary and QR links, www/bare-domain/email autolinks`)
  }
  const root = mindmapWithLinks(Transformer, `# www.example.org/a/\n\n## [Read the notes](${href})\n\n## ${falseDomains} and docs.example.org\n\n## mailto:help@example.org`, displayWebAddress)
  for (const [content, target, label] of [[root.content, 'https://www.example.org/a/', 'www.example.org/a'], [root.children[0].content, href, 'Read the notes']]) {
    const link = JSDOM.fragment(content).querySelector('a')
    checkLink(link, target, 'mind map')
    assert.equal(link.textContent, label)
  }
  assert.deepEqual([...JSDOM.fragment(root.children[1].content).querySelectorAll('a')].map(a => a.getAttribute('href')), ['https://docs.example.org'])
  checkLink(JSDOM.fragment(root.children[2].content).querySelector('a'), 'mailto:help@example.org', 'mind map mailto')
  assert.equal(JSDOM.fragment(renderInline('`https://example.org/`')).querySelector('a'), null)
  assert.equal(JSDOM.fragment(renderInline('[unsafe](javascript:alert)')).querySelector('a').getAttribute('href'), '#')
  assert.equal(JSDOM.fragment(renderInline('[Research: Notes](./research/private.md)')).querySelector('a'), null)
  const writes = []
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async url => { writes.push(url) } } } })
  assert.equal(linkCopyMessage(await copyLink(qr)), 'Link copied')
  assert.deepEqual(writes, [qr])
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async () => { throw Error('clipboard declined') } } } })
  assert.equal(linkCopyMessage(await copyLink(qr)), 'The link could not be copied.')
  console.log('PASS mind map, inline link boundaries and clipboard success/failure')
} finally {
  await rm(directory, { recursive: true, force: true })
}
