// Run on the laptop with dependencies and generated compiler assets in both checkouts.
// TW_LIBRARY_ROOT=<read-only vault> node scripts/release/compare-library.mjs <baseline checkout>
// Pass --allow-table-and-mindmap to permit those two render changes.
// Pass --signatures for before/after structural signatures. Combine with --counts-only to aggregate them without listing slides.
// By default only the counts are printed. Both compilers receive the same source and file scope.
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { escapeHtml } from '../../compiler/scripts/lib/00-html.mjs'

const candidateRoot = fileURLToPath(new URL('../../', import.meta.url))
const libraryRoot = process.env.TW_LIBRARY_ROOT
const [, , baselineRoot, ...flags] = process.argv
const allowTableAndMindmap = flags.includes('--allow-table-and-mindmap')
const showSignatures = flags.includes('--signatures')
const countsOnly = flags.includes('--counts-only')

function digest(content) {
  return createHash('sha256').update(content).digest('hex')
}

function pointListTreatments(html) {
  return Array.from(html.matchAll(/<ul\s+class="([^"]*\bfeature-list\b[^"]*)"([^>]*)>/g), ([, classes, attrs]) => {
    const names = classes.split(' ')
    const automatic = attrs.match(/\sdata-auto-list-style="(icons|logos)"/)?.[1]
    const treatment = names.includes('fl-plain') ? 'plain bullets'
      : names.includes('fl-numbered') ? 'numbered list'
      : names.includes('fl-cards') ? (automatic === 'logos' ? 'logo boxes' : 'icon boxes')
      : automatic === 'logos' ? 'logo list' : 'icon list'
    return { automatic, treatment }
  })
}

async function loadCheckout(root) {
  const load = (file) => import(pathToFileURL(join(root, file)).href)
  const [scan, refs, compiler, sections] = await Promise.all([
    load('src/main/talk-scan.mjs'),
    load('src/main/image-refs.ts'),
    load('compiler/scripts/lib/08-source-adapters.mjs'),
    load('compiler/scripts/lib/04-html-extraction.mjs'),
  ])
  const paths = scan.scanTalkFoldersSync(libraryRoot).map(({ dir, outlineName }) => {
    const path = join(dir, outlineName)
    return [relative(libraryRoot, path), path]
  })
  // These sheets change table paint without changing the section markup or picture key.
  const tableStyles = await Promise.all(['table.css', 'zz-scene-stats-chart-table.css'].map(async name =>
    digest(await readFile(join(root, 'compiler/assets/styles/skin', name)))))
  return {
    paths: new Map(paths),
    async compile(path, text, sourceStat) {
      const outline = refs.resolveImageRefs(text, libraryRoot, path)
      const model = await compiler.prepareSource(path, outline, null, sourceStat, undefined, {
        ...compiler.THUMBNAIL_MEDIA_OPTIONS,
        allowedAssetRoots: [libraryRoot],
      })
      // Concurrent asset reads can assign different output names to clips with the
      // same basename. Compare the asset the clip resolves to, plus its actual markup.
      const assetTargets = new Map(model.assets.map(({ name, absolute }) =>
        [escapeHtml(`assets/${name}`), digest(absolute)]))
      const slides = sections.findSlideSections(model.fullHtml)
      if (slides.length !== model.pictureKeys.length) throw new Error('Section and picture counts differ.')
      return slides.map(({ html }, index) => {
        const opener = html.slice(0, html.indexOf('>'))
        const hasTable = /<table class="slide-table[ "]/.test(html)
        const layout = opener.includes(' data-layout="mindmap"') ? 'mindmap' : hasTable ? 'table' : 'other'
        return {
          id: opener.match(/ data-id="([^"]*)"/)?.[1],
          layout,
          pointLists: pointListTreatments(html),
          inlineIcons: (html.match(/\bclass="fl-inline-(?:icon|cross)"/g) ?? []).length,
          quotation: digest(JSON.stringify((model.slides?.[index]?.blocks ?? []).filter(block => block.type === 'quote'))),
          explicitQuote: model.slides?.[index]?.layout === 'quote' && model.slides[index].explicitLayout === true,
          rawMarkup: digest(html),
          markup: digest(html.replace(/(<video\b[^>]*?\ssrc=")(assets\/[^"]+)(")/g,
            (match, before, src, after) => assetTargets.has(src) ? before + assetTargets.get(src) + after : match)),
          picture: model.pictureKeys[index],
          tableStyle: hasTable ? tableStyles.join(':') : null,
          ...(showSignatures ? { html, sourceMarkdown: model.slides?.[index]?.sourceMarkdown ?? '' } : {}),
        }
      })
    },
  }
}

async function compare() {
  if (!libraryRoot || !baselineRoot || flags.length !== Number(allowTableAndMindmap) + Number(showSignatures) + Number(countsOnly)) {
    console.error('Set TW_LIBRARY_ROOT and pass the baseline checkout [--allow-table-and-mindmap] [--signatures] [--counts-only].')
    return 2
  }
  if (!(await stat(libraryRoot)).isDirectory()) return 2

  const [baseline, candidate] = await Promise.all([loadCheckout(baselineRoot), loadCheckout(candidateRoot)])
  const sectionSignature = showSignatures ? (await import('./section-signature.mjs')).sectionSignature : null
  const paths = new Set([...baseline.paths.keys(), ...candidate.paths.keys()])
  const counts = {
    baselineTalks: baseline.paths.size,
    candidateTalks: candidate.paths.size,
    baselineSections: 0,
    candidateSections: 0,
    changedSections: 0,
    changedTableSections: 0,
    changedMindmapSections: 0,
    changedOtherSections: 0,
    changedAutomaticListSections: 0,
    automaticListTransitions: {},
    changedInlineIconSections: 0,
    changedQuoteSections: 0,
    changedExplicitQuoteSections: 0,
    changedSectionKinds: {},
    changedLayoutTransitions: {},
    videoAliasOnlySections: 0,
    addedSectionsByLayout: {},
    removedSectionsByLayout: {},
    changedPictureKeys: 0,
    unmatchedTalks: 0,
    unmatchedSections: 0,
    errors: 0,
  }
  let talk = 0
  for (const key of paths) {
    talk += 1
    const beforePath = baseline.paths.get(key)
    const afterPath = candidate.paths.get(key)
    if (!beforePath || !afterPath) counts.unmatchedTalks += 1

    try {
      const path = beforePath ?? afterPath
      const [text, sourceStat] = await Promise.all([readFile(path, 'utf8'), stat(path)])
      const before = beforePath ? await baseline.compile(beforePath, text, sourceStat) : []
      const after = afterPath ? await candidate.compile(afterPath, text, sourceStat) : []
      counts.baselineSections += before.length
      counts.candidateSections += after.length
      const afterById = new Map()
      for (const section of after) {
        const matches = afterById.get(section.id) ?? []
        matches.push(section)
        afterById.set(section.id, matches)
      }
      const countUnmatched = (which, section) => {
        counts.unmatchedSections += 1
        const layout = sectionSignature?.(section).layout ?? section.layout
        which[layout] = (which[layout] ?? 0) + 1
      }
      for (let index = 0; index < before.length; index += 1) {
        const oldSection = before[index]
        const newSection = oldSection.id && afterById.get(oldSection.id)?.shift()
        if (!newSection) {
          countUnmatched(counts.removedSectionsByLayout, oldSection)
          continue
        }
        const pictureChanged = oldSection.picture !== newSection.picture
        const transitions = new Set()
        for (const [at, next] of newSection.pointLists.entries()) {
          const prior = oldSection.pointLists[at]
          if (next.automatic && (prior?.automatic !== next.automatic || prior?.treatment !== next.treatment)) {
            transitions.add((prior?.treatment ?? 'no point list') + ' → ' + next.treatment)
          }
        }
        if (transitions.size) {
          counts.changedAutomaticListSections += 1
          for (const transition of transitions) {
            counts.automaticListTransitions[transition] = (counts.automaticListTransitions[transition] ?? 0) + 1
          }
        }
        counts.changedPictureKeys += Number(pictureChanged)
        if (oldSection.markup === newSection.markup && !pictureChanged &&
            oldSection.tableStyle === newSection.tableStyle) {
          counts.videoAliasOnlySections += Number(oldSection.rawMarkup !== newSection.rawMarkup)
          continue
        }

        counts.changedSections += 1
        const changedInlineIcons = oldSection.inlineIcons !== newSection.inlineIcons
        const changedQuotation = oldSection.quotation !== newSection.quotation
        counts.changedInlineIconSections += Number(changedInlineIcons)
        counts.changedQuoteSections += Number(changedQuotation)
        counts.changedExplicitQuoteSections += Number(oldSection.explicitQuote || newSection.explicitQuote)
        if (oldSection.layout === 'table' && newSection.layout === 'table') counts.changedTableSections += 1
        else if (oldSection.layout === 'mindmap' && newSection.layout === 'mindmap') counts.changedMindmapSections += 1
        else counts.changedOtherSections += 1
        const kind = transitions.size ? 'automatic list' : changedInlineIcons ? 'inline icons' : changedQuotation ? 'quote'
          : oldSection.layout === newSection.layout ? oldSection.layout : 'other'
        counts.changedSectionKinds[kind] = (counts.changedSectionKinds[kind] ?? 0) + 1
        if (sectionSignature) {
          const before = sectionSignature(oldSection)
          const after = sectionSignature(newSection)
          const layout = `${before.layout} → ${after.layout}`
          counts.changedLayoutTransitions[layout] = (counts.changedLayoutTransitions[layout] ?? 0) + 1
          if (!countsOnly) console.log(JSON.stringify({ talk, section: index + 1, before, after }))
        }
      }
      for (const remaining of afterById.values()) {
        for (const section of remaining) countUnmatched(counts.addedSectionsByLayout, section)
      }
    } catch {
      // Exceptions can contain source text or file names.
      counts.errors += 1
    }
  }
  console.log(JSON.stringify(counts))
  const { changedSections, changedOtherSections, unmatchedTalks, unmatchedSections, errors } = counts
  const unexpectedChanges = allowTableAndMindmap ? changedOtherSections : changedSections
  return paths.size > 0 && !(unexpectedChanges || unmatchedTalks || unmatchedSections || errors) ? 0 : 1
}

try {
  process.exitCode = await compare()
} catch {
  console.error('Library comparison could not start.')
  process.exitCode = 2
}
