import assert from 'node:assert/strict'
import { linkDisplayDifference } from './release/link-display-signature.mjs'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scratch = await mkdtemp(join(tmpdir(), 'tw-compare-library-'))
const baseline = join(scratch, 'baseline')
const vault = join(scratch, 'fixture-private-vault')
const talk = join(vault, 'fixture-private-talk')
const outlinePath = join(talk, 'fixture-private-talk-outline.md')
const outline = `---
auto_title_slide: false
auto_thanks_slide: false
---
# Fixture private deck label

## Fixture private slide title {table}{id=fixture-private-id}{fixture-private-key=fixture-private-value}
{kicker="Fixture private kicker, with spaces"}{table-bands=on}

| Column | Fixture private column |
| --- | --- |
| A | Fixture private cell |

~~~text
{mode=focus}
~~~

<!--
{media-title=overlay}
-->

## Fixture unchanged slide {id=fixture-unchanged-id}

An unchanged paragraph.
`

async function baselineFile(path, contents) {
  const file = join(baseline, path)
  await mkdir(dirname(file), { recursive: true })
  if (contents) await writeFile(file, contents)
  else await copyFile(new URL(`../${path}`, import.meta.url), file)
}

function compare(...flags) {
  return spawnSync(process.execPath, [
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    fileURLToPath(new URL('./release/compare-library.mjs', import.meta.url)),
    baseline, ...flags,
  ], { env: { ...process.env, TW_LIBRARY_ROOT: vault }, encoding: 'utf8' })
}

try {
  await mkdir(talk, { recursive: true })
  await writeFile(outlinePath, outline)
  for (const path of ['src/main/talk-scan.mjs', 'src/main/image-refs.ts', 'compiler/scripts/lib/04-html-extraction.mjs']) {
    await baselineFile(path, `export * from ${JSON.stringify(new URL(`../${path}`, import.meta.url).href)}\n`)
  }
  for (const name of ['table.css', 'zz-scene-stats-chart-table.css']) {
    await baselineFile(`compiler/assets/styles/skin/${name}`)
  }
  // Use the real compiler in both checkouts and simulate one baseline render difference.
  await baselineFile('compiler/scripts/lib/08-source-adapters.mjs', `
    export * from ${JSON.stringify(new URL('../compiler/scripts/lib/08-source-adapters.mjs', import.meta.url).href)}
    import { prepareSource as compile } from ${JSON.stringify(new URL('../compiler/scripts/lib/08-source-adapters.mjs', import.meta.url).href)}
    export async function prepareSource(...args) {
      const model = await compile(...args)
      model.fullHtml = model.fullHtml.replace('<table class="slide-table', () =>
        '<i class="fixture-private-class fixture-private-second-class" title="Fixture private attribute">Fixture private markup</i><table class="slide-table')
      return model
    }
  `)

  const countsOnly = compare()
  assert.equal(countsOnly.stderr, '')
  assert.equal(countsOnly.status, 1)
  const counts = JSON.parse(countsOnly.stdout)
  for (const [key, expected] of Object.entries({
    baselineTalks: 1,
    candidateTalks: 1,
    baselineSections: 2,
    candidateSections: 2,
    changedSections: 1,
    changedTableSections: 1,
    changedMindmapSections: 0,
    changedOtherSections: 0,
    changedPictureKeys: 0,
    unmatchedTalks: 0,
    unmatchedSections: 0,
    errors: 0,
  })) assert.equal(counts[key], expected, key)

  const linkOnly = compare('--signatures', '--counts-only', '--allow-link-display')
  assert.equal(linkOnly.status, 1, 'a table element change is refused by the link allowance')
  assert.equal(JSON.parse(linkOnly.stdout).otherChangedSections, 1)


  const detailed = compare('--signatures', '--allow-table-and-mindmap')
  assert.equal(detailed.status, 0, detailed.stderr)
  assert.equal(detailed.stderr, '')
  const [signature, summary, ...extra] = detailed.stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(extra, [])
  for (const [key, expected] of Object.entries(counts)) {
    if (!['changedLayoutTransitions', 'tableChanges'].includes(key)) assert.deepEqual(summary[key], expected, key)
  }
  assert.equal(signature.talk, 1)
  assert.equal(signature.section, 1)
  const { before, after } = signature
  assert.deepEqual(after.tokens, ['{id=…}', '{kicker=…}', '{layout=table}', '{table-bands=on}'])
  assert.equal(after.layout, 'table')
  assert.deepEqual(before, { ...after, elements: after.elements + 1, classes: after.classes + 2 })
  assert.ok(after.elements > 1 && after.classes > 0)
  assert.doesNotMatch(detailed.stdout, /fixture[ -]private/i)
  assert.deepEqual(await readdir(vault), ['fixture-private-talk'])
  assert.deepEqual(await readdir(talk), ['fixture-private-talk-outline.md'])
  assert.equal(await readFile(outlinePath, 'utf8'), outline)
  const oldLink = '<section><h1>Join at handouts.fyi/workshop/</h1></section>'
  const address = '<a href="https://handouts.fyi/workshop/" target="_blank" rel="noopener noreferrer">handouts.fyi/workshop</a>'
  const newLink = '<section><h1>Join at ' + address + '</h1></section>'
  assert.equal(linkDisplayDifference(oldLink, newLink), null, 'autolink markup and shortening are allowed')
  assert.ok(linkDisplayDifference(newLink, newLink.replace('fyi/workshop/', 'fyi/different/')), 'existing destination changes still fail')
  assert.ok(linkDisplayDifference(newLink, newLink.replace('Join at', 'Leave at')), 'ordinary slide text changes still fail')
  const oldCitation = '<section><cite>Source handouts.fyi/workshop/</cite></section>'
  const newCitation = '<section><cite><span class="cite-text">Source ' + address.replace('<a ', '<a aria-label="https://handouts.fyi/workshop/" title="https://handouts.fyi/workshop/" ') + '</span></cite></section>'
  assert.equal(linkDisplayDifference(oldCitation, newCitation), null, 'citation wrappers created for a new link are allowed')
  assert.ok(linkDisplayDifference(oldCitation, newCitation.replace('Source ', 'Other ')), 'citation text changes still fail')
  const oldQr = '<section><figcaption class="qr-caption" title="handouts.fyi/workshop/" aria-label="handouts.fyi/workshop/"><span class="qr-part">handouts.fyi</span></figcaption></section>'
  const newQr = '<section><figcaption class="qr-caption">' + address.replace('<a ', '<a aria-label="handouts.fyi/workshop/" title="handouts.fyi/workshop/" ') + '</figcaption></section>'
  assert.equal(linkDisplayDifference(oldQr, newQr), null, 'QR captions can gain an anchor and show the address path')
  assert.ok(linkDisplayDifference(newQr, oldQr), 'removing an existing QR link still fails')
  const filename = '<section><p>Load data.db.</p></section>'
  const invented = '<section><p>Load <a href="https://data.db" target="_blank" rel="noopener noreferrer">data.db</a>.</p></section>'
  assert.equal(linkDisplayDifference(filename, invented), 'unwritten destination')
  assert.equal(linkDisplayDifference(filename, invented, 'Load https://data.db.'), null, 'an explicitly written address is allowed')
  const hill = join(talk, '_hill-climb', 'draft')
  await mkdir(hill, { recursive: true })
  await writeFile(join(hill, 'outline-round-1.md'), '### A draft\n\nA slide.\n')
  const expanded = compare('--signatures', '--counts-only', '--all-outlines')
  assert.equal(JSON.parse(expanded.stdout).baselineTalks, 2, 'include a nested draft outside the talk index')
  console.log('PASS  comparator keeps counts by default and emits only structural signatures on request')
} finally {
  await rm(scratch, { recursive: true, force: true })
}
