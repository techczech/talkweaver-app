// The synchronous Inspector work on consecutive Markdown list revisions in a large talk.
import assert from 'node:assert/strict'
import { readOutlineSlides } from '../src/shared/feedback-accept.ts'
import { deckListStyleForSlide, inheritedTitleToneForSlide, inheritedTitleLookForSlide, pictureSideForSlide } from '../src/shared/deck-frame.ts'
import { designsFor } from '../src/renderer/src/components/rightPanelDesigns.ts'

const preamble = [
  '---', 'outline_version: 2', 'title: Synthetic orchard', 'title_look: tab', 'title_look_tone: soft',
  'defaults:', '  icons: on', '---', '', '## Orchard', '{id=orchard}', ''
]
const source = [
  ...preamble,
  ...Array.from({ length: 132 }, (_, index) => [
    `### Orchard item ${index + 1}`, `{id=item-${index + 1}}`, '',
    '- Measure the first orchard bed', '- Read the numbers and mark each column',
    '  - Check whether the northern row is ready for picking',
    '- Add the details to the delivery sheet and sort by crate',
    '- Look at the remaining rows and check the inventory', '',
    index % 11 === 4 ? '[Embed: https://example.org/forest]' : `![Orchard](orchard-${index % 24}.png)`,
    '', '> Note what changed and discuss it with the other team.', ''
  ]).flat()
].join('\n')
const revisions = Array.from({ length: 48 }, (_, index) =>
  source.replace('Measure the first orchard bed', `Measure the first orchard bed ${index}${index % 2 ? '\n- ' : ''}`))
const headingLine = preamble.length + 1
const row = { source_line: headingLine, bullet_count: 4, image_count: 1, title_layout: 'top', has_design_content: true }

function inspect(outline) {
  const read = readOutlineSlides(outline)
  const deckListStyle = deckListStyleForSlide(outline, headingLine)
  assert.equal(inheritedTitleToneForSlide(outline, headingLine), 'soft')
  assert.equal(inheritedTitleLookForSlide(outline, headingLine), 'tab')
  const pictureSide = pictureSideForSlide(outline, headingLine)
  const model = { layoutName: 'list', selectedTokens: {}, deckListStyle }
  const designs = designsFor(outline, 'item-1', row, model, false, pictureSide, '', read)
  const numbered = designs.find(design => design.label === 'Numbered')
  assert.ok(numbered?.check?.words.includes('orchard'), 'Design checks use the current slide’s words')
}

function time(work) {
  const start = performance.now()
  for (const revision of revisions) work(revision)
  return performance.now() - start
}

for (const revision of revisions.slice(0, 10)) inspect(revision)
const ratios = []
for (let run = 0; run < 3; run++) {
  const readMs = time(readOutlineSlides)
  const inspectorMs = time(inspect)
  ratios.push(inspectorMs / readMs)
  console.log(`48 list edits: Inspector ${inspectorMs.toFixed(1)} ms, one outline parse per edit ${readMs.toFixed(1)} ms`)
}
// Scale with the runner's parsing speed. The old path re-parsed the same revision for each
// inherited option and each design reader, taking about 10 times one outline read.
assert.ok(ratios.sort((a, b) => a - b)[1] < 5, 'The Inspector must fit within five outline reads per list edit')
