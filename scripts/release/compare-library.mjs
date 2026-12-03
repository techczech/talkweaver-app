// Run on the laptop with dependencies and generated compiler assets in both checkouts.
// TW_LIBRARY_ROOT=<read-only vault> node scripts/release/compare-library.mjs <baseline checkout>
// Pass --allow-table-and-mindmap to permit those two render changes.
// Pass --allow-link-display with --signatures to permit written address and link markup changes.
// Pass --signatures for before/after structural signatures. Combine with --counts-only to aggregate them without listing slides.
// Pass --all-outlines to include nested and alternate outlines outside the app's talk index.
// By default only the counts are printed. Both compilers receive the same source and file scope.
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { escapeHtml } from '../../compiler/scripts/lib/00-html.mjs'

const candidateRoot = fileURLToPath(new URL('../../', import.meta.url))
const libraryRoot = process.env.TW_LIBRARY_ROOT
const [, , baselineRoot, ...flags] = process.argv
const allowTableAndMindmap = flags.includes('--allow-table-and-mindmap')
const showSignatures = flags.includes('--signatures')
const countsOnly = flags.includes('--counts-only')
const allowLinkDisplay = flags.includes('--allow-link-display')
const allOutlines = flags.includes('--all-outlines')

async function walkOutlines(dir) {
  const paths = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory() && !entry.name.startsWith('.') &&
        !/^(?:node_modules|research|dist|assets|out|_presentations|_slide-versions|_assets)$/i.test(entry.name)) {
      paths.push(...await walkOutlines(path))
    } else if (entry.isFile() && /(?:^|[-_.])outline(?=[-_.]|$).*\.md$/i.test(entry.name)) {
      paths.push([relative(libraryRoot, path), path])
    }
  }
  return paths
}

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

async function loadCheckout(root, expandedPaths) {
  const load = (file) => import(pathToFileURL(join(root, file)).href)
  const [scan, refs, compiler, sections] = await Promise.all([
    load('src/main/talk-scan.mjs'),
    load('src/main/image-refs.ts'),
    load('compiler/scripts/lib/08-source-adapters.mjs'),
    load('compiler/scripts/lib/04-html-extraction.mjs'),
  ])
  const paths = expandedPaths ?? scan.scanTalkFoldersSync(libraryRoot).map(({ dir, outlineName }) => {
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
        const stableMarkup = html.replace(/(<video\b[^>]*?\ssrc=")(assets\/[^"]+)(")/g,
          (match, before, src, after) => assetTargets.has(src) ? before + assetTargets.get(src) + after : match)
        return {
          id: opener.match(/ data-id="([^"]*)"/)?.[1],
          layout,
          pointLists: pointListTreatments(html),
          inlineIcons: (html.match(/\bclass="fl-inline-(?:icon|cross)"/g) ?? []).length,
          quotation: digest(JSON.stringify((model.slides?.[index]?.blocks ?? []).filter(block => block.type === 'quote'))),
          explicitQuote: model.slides?.[index]?.layout === 'quote' && model.slides[index].explicitLayout === true,
          rawMarkup: digest(html),
          markup: digest(stableMarkup),
          ...(allowLinkDisplay ? { stableMarkup } : {}),
          picture: model.pictureKeys[index],
          tableStyle: hasTable ? tableStyles.join(':') : null,
          ...(showSignatures ? { html, sourceMarkdown: model.slides?.[index]?.sourceMarkdown ?? '' } : {}),
        }
      })
    },
  }
}

async function compare() {
  if (!libraryRoot || !baselineRoot || flags.length !== Number(allowTableAndMindmap) + Number(showSignatures) + Number(countsOnly) + Number(allowLinkDisplay) + Number(allOutlines) || (allowLinkDisplay && !showSignatures)) {
    console.error('Set TW_LIBRARY_ROOT and pass the baseline checkout [--allow-table-and-mindmap] [--signatures] [--counts-only] [--allow-link-display] [--all-outlines].')
    return 2
  }
  if (!(await stat(libraryRoot)).isDirectory()) return 2

  const expandedPaths = allOutlines ? await walkOutlines(libraryRoot) : undefined
  const [baseline, candidate] = await Promise.all([loadCheckout(baselineRoot, expandedPaths), loadCheckout(candidateRoot, expandedPaths)])
  const signatures = showSignatures ? await import('./section-signature.mjs') : null
  const sectionSignature = signatures?.sectionSignature
  const linkDisplay = allowLinkDisplay ? await import('./link-display-signature.mjs') : null
  const paths = new Set([...baseline.paths.keys(), ...candidate.paths.keys()])
  const counts = {
    baselineTalks: baseline.paths.size,
    candidateTalks: candidate.paths.size,
    baselineSections: 0,
    candidateSections: 0,
    changedSections: 0,
    ...(allowLinkDisplay ? { linkDisplayOnlySections: 0, otherChangedSections: 0, linkDifferenceTypes: {} } : {}),
    changedTableSections: 0,
    literalTableIconText: { baseline: 0, candidate: 0 },
    tableChanges: {
      formerlyAccentFirstColumn: 0,
      formerlyPlainFirstColumn: 0,
      rowBands: 0,
      dashesAdded: 0,
      authoredAlignmentDrawn: 0,
      authoredIconsDrawn: 0,
    },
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
    errorsByStage: { read: 0, baseline: 0, candidate: 0, signature: 0 },
  }
  let talk = 0
  for (const key of paths) {
    talk += 1
    const beforePath = baseline.paths.get(key)
    const afterPath = candidate.paths.get(key)
    if (!beforePath || !afterPath) counts.unmatchedTalks += 1

    let stage = 'read'
    try {
      const path = beforePath ?? afterPath
      const [text, sourceStat] = await Promise.all([readFile(path, 'utf8'), stat(path)])
      stage = 'baseline'
      const oldResult = beforePath ? await baseline.compile(beforePath, text, sourceStat).catch(() => null) : []
      stage = 'candidate'
      const newResult = afterPath ? await candidate.compile(afterPath, text, sourceStat).catch(() => null) : []
      if (oldResult === null || newResult === null) {
        counts.errors += 1
        counts.errorsByStage.baseline += Number(oldResult === null)
        counts.errorsByStage.candidate += Number(newResult === null)
        continue
      }
      const before = oldResult
      const after = newResult
      stage = 'signature'
      counts.baselineSections += before.length
      counts.candidateSections += after.length
      if (signatures) {
        for (const side of ['baseline', 'candidate']) {
          for (const section of side === 'baseline' ? before : after) {
            if (section.tableStyle) counts.literalTableIconText[side] += signatures.countLiteralTableBraces(section.html)
          }
        }
      }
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
        if (linkDisplay) {
          const difference = oldSection.tableStyle !== newSection.tableStyle ? 'table styles' :
            linkDisplay.linkDisplayDifference(oldSection.stableMarkup, newSection.stableMarkup, newSection.sourceMarkdown)
          counts[difference ? 'otherChangedSections' : 'linkDisplayOnlySections'] += 1
          if (difference) counts.linkDifferenceTypes[difference] = (counts.linkDifferenceTypes[difference] ?? 0) + 1
        }
        const changedInlineIcons = oldSection.inlineIcons !== newSection.inlineIcons
        const changedQuotation = oldSection.quotation !== newSection.quotation
        counts.changedInlineIconSections += Number(changedInlineIcons)
        counts.changedQuoteSections += Number(changedQuotation)
        counts.changedExplicitQuoteSections += Number(oldSection.explicitQuote || newSection.explicitQuote)
        if (oldSection.layout === 'table' && newSection.layout === 'table') {
          counts.changedTableSections += 1
          if (sectionSignature) {
            const details = counts.tableChanges
            const tables = oldSection.html.match(/<table class="slide-table[^"]*"/g) ?? []
            details.formerlyPlainFirstColumn += Number(tables.some(table => table.includes('table-plain-first')))
            details.formerlyAccentFirstColumn += Number(tables.some(table => !table.includes('table-plain-first')))
            details.rowBands += Number(tables.some(table => table.includes('table-row-bands')))
            details.dashesAdded += Number(newSection.html.includes('class="table-empty"'))
            details.authoredAlignmentDrawn += Number(/table-align-(center|right)(?: |")/.test(newSection.html) &&
              (oldSection.html.match(/ class="num"/g)?.length ?? 0) <
              (newSection.html.match(/table-align-(center|right)(?: |")/g)?.length ?? 0))
            details.authoredIconsDrawn += Number(newSection.html.includes('data-table-icon='))
          }
        }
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
      counts.errorsByStage[stage] += 1
    }
  }
  console.log(JSON.stringify(counts))
  const { changedSections, changedOtherSections, unmatchedTalks, unmatchedSections, errors } = counts
  const unexpectedChanges = allowLinkDisplay ? counts.otherChangedSections : allowTableAndMindmap ? changedOtherSections : changedSections
  return paths.size > 0 && !(unexpectedChanges || unmatchedTalks || unmatchedSections || errors ||
    counts.literalTableIconText.candidate > counts.literalTableIconText.baseline) ? 0 : 1
}

try {
  process.exitCode = await compare()
} catch {
  console.error('Library comparison could not start.')
  process.exitCode = 2
}
