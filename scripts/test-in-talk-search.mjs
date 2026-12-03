import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EditorState } from '@codemirror/state'
import { history, undo } from '@codemirror/commands'
import { normalizeIconOverrideKey } from '../compiler/scripts/lib/05-icons.mjs'
import { renderInline } from '../compiler/scripts/lib/00-inline-render.mjs'
import { createTalkSearchIndex } from '../src/renderer/src/lib/inTalkSearch.ts'
import { createOutlineMutator } from '../src/renderer/src/lib/outlineMutation.ts'
import { replaceDocTransaction } from '../src/renderer/src/lib/replaceDocTransaction.ts'

const talk = [
  '# Cover',
  '## Needle in the title {id=needle-id}',
  'A needle in the text.',
  '| Name | Value |',
  '| :--- | ---: |',
  '| needle | adjacent cell |',
  ':::notes',
  'Private needle note',
  ':::',
  '![needle description](assets/needle-photo.jpg "needle caption")',
  '<!-- a needle comment -->',
  '[Simulation: widgets/needle.html]',
  '',
  '## Objects',
  '{mindmap}',
  '- A needle node',
  '',
  '{barchart}',
  '- needle: 3',
  '',
  '## Session {chat}',
  '```chat',
  'Person: a needle line',
  '```',
  '',
  '## Poll',
  '{poll=choice}',
  '- needle option',
  '- Different option',
  '',
  '## Czech',
  'Třicet ŘEŘICH a třicet řeřich.',
].join('\n')
const pictures = new Map([['assets/needle-photo.jpg', 'needle sign']])
const titles = new Map([[2, 'Needle planner']])

test('all locations carry their slide, context and source authority', () => {
  const index = createTalkSearchIndex()
  const { hits } = index.read(talk, pictures, titles).search('needle')
  assert.deepEqual(hits.map(hit => hit.kind).sort(), [
    'title', 'body', 'table', 'notes', 'picture-description', 'picture-caption',
    'picture-file', 'picture-ocr', 'comment', 'embed', 'embed',
    'mindmap', 'chart', 'chat', 'poll'
  ].sort())
  const cell = hits.find(hit => hit.kind === 'table')
  assert.equal(cell.slide.line, 2)
  assert.equal(cell.row, 2)
  assert.match(cell.context.after, /adjacent cell/)
  for (const hit of hits.filter(hit => hit.edit)) {
    assert.equal(talk.slice(hit.edit.from, hit.edit.to).toLowerCase(), 'needle', hit.kind)
  }
  assert.equal(hits.filter(hit => hit.edit === null).length, 4)
  assert.equal(index.read(talk, pictures, titles).search('needle-id').hits.length, 0, 'heading attributes are not titles')
  assert.equal(index.read(talk, pictures, titles).search('i:needle').hits.length, 4)
  assert.equal(index.read(talk, pictures, titles).search('widget:needle planner').hits[0].kind, 'embed')
})

test('Czech matches case-insensitively with accents and canonical Unicode equivalence', () => {
  const prepared = createTalkSearchIndex().read(talk)
  assert.equal(prepared.search('rerich').hits.length, 0)
  const hits = prepared.search('řeřich').hits
  assert.deepEqual(hits.map(hit => talk.slice(hit.edit.from, hit.edit.to)), ['ŘEŘICH', 'řeřich'])
})

test('Match case governs literal terms, operators, and the ranges Replace all can edit', () => {
  const source = '## Garden\nGarden garden gardener.\n## Czech\nŘech Řech řeCH.'
  const prepared = createTalkSearchIndex().read(source)
  const options = { matchCase: true }
  assert.deepEqual(prepared.search('garden').hits.map(hit => hit.context.match), ['Garden', 'Garden', 'garden', 'garden'])
  const { hits } = prepared.search('garden', '', options)
  assert.deepEqual(hits.map(hit => hit.context.match), ['garden', 'garden'])
  assert.equal(prepared.planReplace(hits, 'plot').text, source.replace('garden gardener', 'plot ploter'))
  assert.equal(prepared.search('t:garden', '', options).hits.length, 0)
  assert.deepEqual(prepared.search('e:Řech', '', options).hits.map(hit => hit.context.match), ['Řech', 'Řech'])
  assert.deepEqual(prepared.search('slide:Garden', '', options).hits.map(hit => hit.context.match), ['Garden', 'Garden'])
})

test('Whole word uses Unicode boundaries and controls slide membership and replacement', () => {
  const source = '## First\nstart art Art artwork art_1 arté art—art.\n## Second\nstart artwork\n## Third\nart and START'
  const prepared = createTalkSearchIndex().read(source)
  const options = { wholeWord: true }
  const whole = prepared.search('art', '', options)
  assert.deepEqual(whole.order, [1, 5])
  assert.deepEqual(whole.hits.map(hit => hit.context.match), ['art', 'Art', 'art', 'art', 'art'])
  const both = prepared.search('art', '', { ...options, matchCase: true })
  assert.equal(prepared.planReplace(both.hits, 'craft').text,
    '## First\nstart craft Art artwork art_1 arté craft—craft.\n## Second\nstart artwork\n## Third\ncraft and START')
  assert.deepEqual(prepared.search('art START', '', options).order, [1, 5])
  assert.deepEqual(prepared.search('e:art and', '', options).hits.map(hit => hit.context.match), ['art and'])
})

test('one Replace All through the outline writer produces one isolated Undo', async () => {
  const prepared = createTalkSearchIndex().read(talk, pictures, titles)
  const { hits } = prepared.search('needle')
  assert.equal(prepared.planReplace([hits.find(hit => hit.kind === 'picture-file')], 'new').count, 0)
  assert.throws(() => prepared.planReplace([hits.find(hit => hit.kind === 'comment')], '-->'), /comment/i)
  const plan = prepared.planReplace(hits, 'new')
  assert.equal(plan.count, 11)
  const after = createTalkSearchIndex().read(plan.text, pictures, titles).search('needle').hits
  assert.deepEqual(after.map(hit => hit.kind).sort(), ['embed', 'embed', 'picture-file', 'picture-ocr'])
  assert.match(plan.text, /\{id=needle-id\}/)

  let state = EditorState.create({ doc: talk, extensions: [history()] })
  const path = '/test/outline.md'
  const writes = []
  const mutator = createOutlineMutator({
    bufferFor: candidate => candidate === path ? {
      read: () => state.doc.toString(),
      apply: (_path, next, opts) => {
        state = state.update(replaceDocTransaction(state.doc.toString(), next, opts)).state
        return state.doc.toString()
      },
      adopt: () => {},
    } : null,
    settled: async () => {},
    write: async (_path, text) => { writes.push(text); return { ok: true } },
  })
  const edit = await mutator.apply(path, () => plan.text, { base: talk, ownUndoStep: true })
  assert.equal(edit.ok, true)
  assert.deepEqual(writes, [plan.text])
  assert.equal(undo({ state, dispatch: tr => { state = tr.state } }), true)
  assert.equal(state.doc.toString(), talk)
  const single = prepared.planReplace([hits[0]], 'new')
  assert.equal(single.count, 1)
  assert.equal(single.text, talk.replace('Needle in the title', 'new in the title'))
  const stale = await mutator.apply(path, () => plan.text, { base: plan.text, ownUndoStep: true })
  assert.equal(stale.ok, false)
  assert.equal(writes.length, 1)
})

test('Replace leaves inline markup untouched while still editing the visible words', () => {
  const cases = [
    ['- Needle {icon=lucide:brain}{title=needle}', '- ZZ {icon=lucide:brain}{title=needle}'],
    ['[Needle](https://needle.example.com/a(needle) "needle")', '[ZZ](https://needle.example.com/a(needle) "needle")'],
    ['<span class="needle > value">Needle</span>', '<span class="needle > value">ZZ</span>'],
    ['<a href="needle.html">Needle</a>', '<a href="needle.html">ZZ</a>'],
    ['<span title="![Needle](needle.png)">Needle</span>', '<span title="![Needle](needle.png)">ZZ</span>'],
    ['[Needle](<needle pictures.png> "literal ![Needle](needle.png)")',
      '[ZZ](<needle pictures.png> "literal ![Needle](needle.png)")'],
    ["[Needle](https://example.org/\\)needle)", "[ZZ](https://example.org/\\)needle)"],
    ['![Needle](needle.png){width=needle} beside Needle', '![ZZ](needle.png){width=needle} beside ZZ'],
    ['# Needle {id=needle}', '# ZZ {id=needle}'],
    ['| Column | Name |\n| --- | --- |\n| Needle {icon=needle} | [Needle](needle) |',
      '| Column | Name |\n| --- | --- |\n| ZZ {icon=needle} | [ZZ](needle) |'],
    [':::notes\nNeedle {icon=needle}\n:::', ':::notes\nZZ {icon=needle}\n:::'],
    ['{mindmap}\n- Needle {icon=needle}', '{mindmap}\n- ZZ {icon=needle}'],
    ['<span\n  class="needle">Needle</span>', '<span\n  class="needle">ZZ</span>'],
    ['<img src="needle.png" alt="needle" title="needle"> Needle',
      '<img src="needle.png" alt="needle" title="needle"> ZZ']
  ]
  for (const [source, expected] of cases) {
    const prepared = createTalkSearchIndex().read('## Slide\n' + source)
    const hits = prepared.search('needle').hits
    assert.equal(prepared.planReplace(hits, 'ZZ').text, '## Slide\n' + expected, source)
  }
})

test('Replace preserves the icon groups on both sides of a contrast row', () => {
  const source = '## Slide {contrast}\n- Old needle {icon=needle} :: New needle {needle}\n- Before needle {NEEDLE} :: After needle {icon=needle}'
  const prepared = createTalkSearchIndex().read(source)
  const plan = prepared.planReplace(prepared.search('needle').hits, 'ZZ')
  assert.equal(plan.count, 4)
  assert.equal(plan.text, '## Slide {contrast}\n- Old ZZ {icon=needle} :: New ZZ {needle}\n- Before ZZ {NEEDLE} :: After ZZ {icon=needle}')
})

test('Replace edits table text and leaves icons and shading in both table syntaxes', () => {
  const source = [
    '## Pipe table',
    '| Crop | Count |',
    '| --- | ---: |',
    '| {icon=lucide:check!} Check crop {mark=column} | {mark} Check again |',
    '| Keep {check} as text {mark=row} | 12 |',
    '## List table {table}',
    '- Heading {mark=row} Check {icon=check}',
    '  - Check{check} {mark=column}',
    '  - Check :check: {mark}',
    '  - Check<br>:check:',
    '  - Check svgl:github',
  ].join('\n')
  const prepared = createTalkSearchIndex().read(source)
  const hits = prepared.search('check').hits
  assert.equal(hits.length, 8, 'only visible text matches, including bare braces in a pipe cell')
  assert.ok(hits.every(hit => hit.kind === 'table' && hit.edit))
  assert.equal(prepared.search('mark').hits.length, 0)
  assert.equal(prepared.search('github').hits.length, 0)
  assert.equal(prepared.planReplace(hits, 'Counted').text,
    source.replaceAll('Check', 'Counted').replace('Keep {check} as text', 'Keep {Counted} as text'))
})

test('Replace preserves reference-link definitions and can change a visible link label', () => {
  const source = '## Slide\n[Needle][r]\n\n[r]: https://needle.example/needle "needle"\n[other]:\n  <needle folder/needle>'
  const prepared = createTalkSearchIndex().read(source)
  const plan = prepared.planReplace(prepared.search('needle').hits, 'ZZ')
  assert.equal(plan.count, 1)
  assert.equal(plan.text, source.replace('[Needle][r]', '[ZZ][r]'))
})

test('Replace skips complete named, decimal and hexadecimal entities in every editable field', () => {
  const source = '## Amp &amp;\n- nbsp &nbsp;\n| Name | Code |\n| --- | --- |\n| Amp &amp; | 160 &#160; |\n:::notes\n160 &#160;\n:::\n![Amp &amp;](pic.png "xa0 &#xa0;")\n<!-- Amp &amp; -->'
  const expected = '## A &amp;\n- B &nbsp;\n| Name | Code |\n| --- | --- |\n| A &amp; | C &#160; |\n:::notes\nC &#160;\n:::\n![A &amp;](pic.png "D &#xa0;")\n<!-- A &amp; -->'
  const index = createTalkSearchIndex()
  let text = source
  for (const [query, replacement] of [['amp', 'A'], ['nbsp', 'B'], ['160', 'C'], ['xa0', 'D']]) {
    const prepared = index.read(text)
    text = prepared.planReplace(prepared.search(query).hits, replacement).text
  }
  assert.equal(text, expected)
  for (const entity of ['&amp;', '&nbsp;', '&#160;', '&#xa0;']) {
    assert.equal(index.read(text).search(entity).hits.length, 0)
  }
})

test('Replace All across 400 slides preserves every trigger and link', () => {
  const slides = Array.from({ length: 400 }, (_, i) =>
    '## Slide ' + i + '\n- Text {icon=lucide:brain}\n[Text](https://example.com/path)')
  const prepared = createTalkSearchIndex().read(slides.join('\n'))
  const plan = prepared.planReplace(prepared.search('e').hits, 'E')
  const expected = slides.map(slide => slide.replace('Slide', 'SlidE').replaceAll('Text', 'TExt')).join('\n')
  assert.equal(plan.text === expected, true)
  assert.equal(plan.count, 1200)
})

test('Replace refuses new line structure and either square bracket in picture descriptions', () => {
  for (const [content, query, replacement] of [
    ['Needle text', 'needle', '# New'],
    ['Needle text', 'needle', '\x60\x60\x60'],
    ['Needle text', 'needle', '- new'],
    ['Needle text', 'needle', '1. new'],
    ['Needle # heading', 'needle', ''],
    [':::notes\nNeedle text\n:::', 'needle', '## split the notes'],
    ['![Needle](picture.png)', 'needle', 'open ['],
    ['![Needle](picture.png)', 'needle', 'close ]'],
  ]) {
    const prepared = createTalkSearchIndex().read('## Slide\n' + content)
    const { hits } = prepared.search(query)
    assert.equal(hits.filter(hit => hit.edit).length, 1, content)
    assert.throws(() => prepared.planReplace(hits, replacement), /Markdown structure/, content + ' → ' + replacement)
  }
  const existingList = createTalkSearchIndex().read('## Slide\n- Needle text')
  assert.equal(existingList.planReplace(existingList.search('needle').hits, 'Updated').text, '## Slide\n- Updated text')
})

test('Replace reports stale hits and rejects the entire mixed batch', () => {
  const index = createTalkSearchIndex()
  const previous = index.read('## Slide\nNeedle')
  const old = previous.search('needle').hits[0]
  const current = index.read('## Slide\nNew line\nNeedle')
  assert.throws(() => current.planReplace([current.search('needle').hits[0], old], 'ZZ'), /Search again — the talk changed/)
})

test('120 slides: keystroke search comes in under 50 ms', () => {
  const source = '# Deck\n' + Array.from({ length: 120 }, (_, i) =>
    talk.replaceAll(/^#+ .*$/gm, '').replace('Needle in the title', '') // keep realistic sources and vary headings
      .split('\n').filter(line => line.trim()).join('\n')
      .replace(/^/, '## Source slide ' + i + '\n')
  ).join('\n')
  const index = createTalkSearchIndex()
  const started = performance.now()
  const prepared = index.read(source, pictures)
  const indexed = performance.now() - started
  const queries = ['n', 'ne', 'nee', 'need', 'needl', 'needle']
  const samples = queries.map(() => [])
  let maxCpu = 0
  for (let trial = 0; trial < 5; trial++) {
    queries.forEach((query, index) => {
      const cpuStart = process.threadCpuUsage()
      const start = performance.now()
      const result = prepared.search(query)
      samples[index].push(performance.now() - start)
      const cpu = process.threadCpuUsage(cpuStart)
      maxCpu = Math.max(maxCpu, (cpu.user + cpu.system) / 1000)
      assert.equal(result.order.length, 120)
    })
  }
  // Every prefix is an uncached query. A shared CI runner can deschedule Node in
  // the middle of one sample, so use the median for each prefix and also cap CPU.
  const medians = samples.map(sample => sample.slice().sort((a, b) => a - b)[2])
  const maxWall = Math.max(...samples.flat())
  const slowestMedian = Math.max(...medians)
  console.log('120 slides · index ' + indexed.toFixed(2) + ' ms · key medians ' +
    medians.map(ms => ms.toFixed(2)).join(', ') + ' ms · peak wall ' + maxWall.toFixed(2) +
    ' ms · peak thread CPU ' + maxCpu.toFixed(2) + ' ms')
  assert.ok(slowestMedian < 50, 'slowest keystroke median ' + slowestMedian.toFixed(2) + ' ms')
  assert.ok(maxCpu < 50, 'slowest keystroke CPU time ' + maxCpu.toFixed(2) + ' ms')
})

test('bare HTTP URLs remain findable and only prose is replaced', () => {
  const source = '## Slide\nNeedle https://needle.test/a(needle)?q=needle&other=1 and HTTP://needle.test/{icon=needle}.'
  const prepared = createTalkSearchIndex().read(source)
  const { hits } = prepared.search('needle')
  assert.equal(hits.length, 6)
  assert.equal(hits.filter(hit => hit.edit).length, 1)
  assert.equal(prepared.planReplace(hits, 'new').text, source.replace('Needle', 'new'))
  assert.equal(prepared.search('https://needle.test/a(needle)?q=needle&other=1').hits.length, 1)
})

test('Find indexes visible brace text and protects it from Replace', () => {
  const source = [
    '## Slide {id=secret}',
    'Prose: the set {a, b}',
    '- List: the set {a, b}',
    '- A literal {this-is-not-a-known-icon}',
    '- An icon {lucide:brain}',
    '- Another icon {brain}',
    '- An explicit icon {icon=hidden}{title=hidden}',
  ].join('\n')
  const prepared = createTalkSearchIndex().read(source, undefined, undefined, normalizeIconOverrideKey)
  const { hits } = prepared.search('{a, b}')
  assert.equal(hits.filter(hit => hit.context.match === '{a, b}').length, 2)
  assert.ok(hits.every(hit => !hit.edit))
  assert.equal(prepared.planReplace(hits, 'new').count, 0)
  assert.equal(prepared.search('this-is-not-a-known-icon').hits.length, 1)
  for (const term of ['secret', 'brain', 'hidden']) assert.equal(prepared.search(term).hits.length, 0)
})

test('Replace refuses contrast separators, indented code and empty poll items', () => {
  for (const [source, query, replacement, message] of [
    ['## Slide {contrast}\n- Left item :: Right item', 'item', 'extra :: side', /contrast.*separator/i],
    ['## Slide\n{contrast=tint}\n- Left x: Right', 'x', ':', /contrast.*separator/i],
    ['## Slide\nNeedle text', 'needle', '    ', /indented code/i],
    ['## Slide\n   Needle text', 'needle', '\t', /indented code/i],
    ['## Slide\n{poll=single}\n- Needle\n- Other', 'needle', '', /poll.*empty/i],
    ['## Slide {poll=ranking}\n1. x x\n2. Other', 'x', ' ', /poll.*empty/i],
    ['## Slide {poll=single}\n- Needle {icon=lucide:check}\n- Other', 'needle', '', /poll.*empty/i],
  ]) {
    const prepared = createTalkSearchIndex().read(source)
    const { hits } = prepared.search(query)
    assert.ok(hits.some(hit => hit.edit))
    assert.throws(() => prepared.planReplace(hits, replacement), message)
  }
  const contrast = createTalkSearchIndex().read('## Slide {contrast}\n- Left :: Right')
  assert.equal(contrast.planReplace(contrast.search('left').hits, 'Updated').text, '## Slide {contrast}\n- Updated :: Right')
  const plain = createTalkSearchIndex().read('## Slide\nTime: Needle\n- Needle')
  assert.equal(plain.planReplace(plain.search('needle').hits, '::').count, 2)
})

test('regex is opt-in, validates syntax and supports different captures per match', () => {
  const prepared = createTalkSearchIndex().read('## Slide\nPlot 12, plot 34, plot 56x.\nplot (.')
  const regex = { regex: true, wholeWord: true }
  assert.equal(prepared.search('plot (\\d+)').hits.length, 0)
  assert.match(prepared.search('(', '', regex).error, /invalid regular expression/i)
  assert.equal(prepared.search('(').hits.length, 1)
  const run = prepared.search('(plot) (?<number>\\d+)', '', regex)
  assert.deepEqual(run.hits.map(hit => hit.context.match), ['Plot 12', 'plot 34'])
  assert.equal(prepared.planReplace(run.hits, '$<number>-$1-$$-$&').text,
    '## Slide\n12-Plot-$-Plot 12, 34-plot-$-plot 34, plot 56x.\nplot (.')
  assert.equal(prepared.search('(plot) (\\d+)', '', { ...regex, matchCase: true }).hits.length, 1)
  assert.equal(prepared.search('^', '', regex).hits.length, 0)
  const protectedUrl = createTalkSearchIndex().read('## Slide\nType 4 or see https://site.test/Type5.')
  assert.equal(protectedUrl.search('Type\\s*\\d', '', regex).hits.filter(hit => hit.edit).length, 1)
})

test('regex searches repeated text without backtracking', () => {
  const prepared = createTalkSearchIndex().read('## Slide\n' + 'a'.repeat(40_000) + '!')
  const run = prepared.search('^(a+)+$', '', { regex: true })
  assert.equal(run.error, undefined)
  assert.equal(run.hits.length, 0)
})

test('Replace refuses newly exposed markup and removal of contrast structure', () => {
  const cases = [
    ['## Slide\n- Apple {brain} pie', ' pie$', '', true],
    ['## Title {poll} more', ' more', '', false],
    ['## Slide\n- Apple pie', 'pie', '{brain}', false],
    ['## Slide\nApple {icon=brain} pie', ' pie$', '', true],
    ['## Table {table}\n- Apple {brain} pie\n  - Value', ' pie$', '', true],
    ['## Slide {contrast}\n- Left :: Right', '::', '', false],
    ['## Slide {contrast}\n- Left :: Right x: end', '::|x', ':', true]
  ]
  for (const [source, query, replacement, regex] of cases) {
    const prepared = createTalkSearchIndex().read(source, undefined, undefined, normalizeIconOverrideKey)
    const hits = prepared.search(query, '', { regex }).hits
    assert.ok(hits.some(hit => hit.edit), source)
    assert.throws(() => prepared.planReplace(hits, replacement), /structure|separator|icon|attribute/i, source)
  }
  const source = '## Slide\n- Apple {not-an-icon-name} pie'
  const prepared = createTalkSearchIndex().read(source, undefined, undefined, normalizeIconOverrideKey)
  assert.equal(prepared.planReplace(prepared.search(' pie$', '', { regex: true }).hits, '').text,
    '## Slide\n- Apple {not-an-icon-name}')
})

test('regex matches in NFC and substitutes captures with the authored spelling', () => {
  const prepared = createTalkSearchIndex().read('## Slide\n😀 ŘEŘICH 12.')
  const run = prepared.search('(?<word>řeřich) (\\d+)', '', { regex: true })
  assert.equal(run.hits[0]?.context.match, 'ŘEŘICH 12')
  assert.equal(prepared.planReplace(run.hits, '$2 $<word>').text, '## Slide\n😀 12 ŘEŘICH.')
  const literal = prepared.search('slide')
  assert.strictEqual(prepared.search('(?<word>řeřich) (\\d+)', '', { regex: true }), run)
  assert.strictEqual(prepared.search('slide'), literal)
})

test('www and email links in the compiled slide stay editable in the outline', () => {
  const prose = 'See www.example.org or email a@example.org and <b@example.org>.'
  assert.equal((renderInline(prose).match(/<a href=/g) ?? []).length, 3)
  const prepared = createTalkSearchIndex().read('## Slide\n' + prose)
  assert.equal(prepared.planReplace(prepared.search('example').hits, 'test').count, 3)
})
