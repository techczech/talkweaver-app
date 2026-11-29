import { parseHeadingAttrs } from '../../compiler/scripts/lib/02-triggers-layout.mjs'
import { authoredLayoutDecision } from '../../compiler/scripts/lib/authored-layout.mjs'
import { LAYOUT_DOCTOR_VOCABULARY, type LayoutDoctorFinding } from './layout-doctor.ts'
import { isRegisteredTriggerToken } from './layout-registry/vocabulary.ts'
import { layoutDisplayName } from './layout-registry/options.ts'
import { LayoutVerbError, removeCompetingLayoutTags } from './layout-verbs.ts'
import { normalizePositions } from './outline-normalize.ts'
import { outlineSaveChange } from './outline-save-changes.ts'
import { compilerFactsOf, type SlideLayoutFacts, type SlideToken } from './plain-view-compiler-facts.ts'

// The compiler merges explicit layout tags into one last-wins key. Other attributes can imply
// a layout and still be read independently, e.g. cards=rows, cols=2 and numbered.
function shadowedLayoutTags(slide: SlideLayoutFacts): SlideToken[] {
  const winner = slide.decision
  if (!slide.consistent || winner?.by !== 'layout' || !slide.tokens.some(token => token.attrs.layout === winner.layout)) return []
  return slide.tokens.filter(token =>
    typeof token.attrs.layout === 'string' && token.attrs.layout !== winner.layout && Object.keys(token.attrs).length === 1
  )
}

function listTagsWithoutPoints(slide: SlideLayoutFacts): SlideToken[] {
  if (!slide.consistent || !slide.final || slide.final.hasList || slide.decision?.layout !== 'list') return []
  return slide.tokens.filter(token => token.attrs.layout === 'list' && Object.keys(token.attrs).length === 1)
}

// These values can imply a layout of their own, even when a different explicit layout wins.
function possiblyUnusedTags(slide: SlideLayoutFacts): SlideToken[] {
  if (!slide.consistent || !slide.final || slide.decision?.by !== 'layout') return []
  return slide.tokens.filter(token => {
    if (!token.raw.includes('=') || !isRegisteredTriggerToken(token.raw, LAYOUT_DOCTOR_VOCABULARY)) return false
    const role = token.attrs.role
    const implied = role === 'section-title' || role === 'subsection-title'
      ? role
      : authoredLayoutDecision(token.attrs, Object.keys(token.attrs))?.layout
    return typeof implied === 'string' && token.attrs.layout === undefined && implied !== slide.decision?.layout
  })
}

/** Verify each candidate independently against the same compiled outline. */
export async function noEffectTagFindings(
  text: string, compile: (text: string) => Promise<string | null>, signal?: AbortSignal
): Promise<LayoutDoctorFinding[]> {
  let baseline: string | null | undefined
  const findings: LayoutDoctorFinding[] = []
  const facts = compilerFactsOf(text)
  for (const slide of facts.slideLayouts.values()) {
    for (const token of possiblyUnusedTags(slide)) {
      signal?.throwIfAborted()
      const position = { line: token.line + 1, column: token.from + 1 }
      const plan = planCompetingLayoutRepair(text, slide.headingLine + 1, 'no-effect-tag', position)
      if (!plan.ok) continue
      if (baseline === undefined) baseline = await compile(text)
      if (baseline === null) return []
      signal?.throwIfAborted()
      if (await compile(plan.text) !== baseline) continue
      findings.push({
        kind: 'no-effect-tag',
        token: token.raw,
        ...position,
        headingLine: slide.headingLine + 1,
        slideTitle: parseHeadingAttrs(facts.bodyLines[slide.headingLine].replace(/^#{2,6}\s+/, '')).title
      })
    }
  }
  return findings
}

export function competingLayoutFindings(text: string): LayoutDoctorFinding[] {
  let facts
  try { facts = compilerFactsOf(text) } catch { return [] }
  const findings: LayoutDoctorFinding[] = []
  for (const slide of facts.slideLayouts.values()) {
    const misplaced = listTagsWithoutPoints(slide)
    if (misplaced.length) {
      findings.push({
        kind: 'list-without-points',
        token: misplaced[0].raw,
        line: misplaced[0].line + 1,
        headingLine: slide.headingLine + 1,
        slideTitle: parseHeadingAttrs(facts.bodyLines[slide.headingLine].replace(/^#{2,6}\s+/, '')).title,
        detail: 'Remove the list tag so the slide can take its layout from the content.'
      })
    }
    const ignored = [...new Set(shadowedLayoutTags(slide).map(token => layoutDisplayName(String(token.attrs.layout))))]
    if (!ignored.length) continue
    const chosen = slide.decision?.layout
    const drawn = slide.final
      ? `Drawn as ${layoutDisplayName(slide.final.layout)}.`
      : 'Drawn as part of the parent slide.'
    const authority = chosen && chosen !== slide.final?.layout
      ? ` The compiler reads ${layoutDisplayName(chosen)} as the slide’s layout tag.`
      : ''
    findings.push({
      kind: 'competing-layouts',
      token: slide.winner?.raw ?? chosen ?? '',
      line: (slide.winner?.line ?? slide.headingLine) + 1,
      headingLine: slide.headingLine + 1,
      slideTitle: parseHeadingAttrs(facts.bodyLines[slide.headingLine].replace(/^#{2,6}\s+/, '')).title,
      detail: `${drawn}${authority} Ignored layout tags: ${ignored.join(', ')}.`
    })
  }
  return findings
}

/** Prefer the repair findings to generic reports on the same heading or token. */
export function withCompetingLayoutFindings(
  findings: LayoutDoctorFinding[], competing: LayoutDoctorFinding[]
): LayoutDoctorFinding[] {
  if (!competing.length) return findings
  const headings = new Set(competing.filter(finding => finding.kind === 'competing-layouts').map(finding => finding.headingLine))
  const tokenKey = (finding: LayoutDoctorFinding): string => JSON.stringify([finding.headingLine, finding.line, finding.token])
  const unused = new Set(competing.filter(finding => finding.kind === 'no-effect-tag').map(tokenKey))
  return [
    ...findings.filter(finding =>
      !(finding.kind === 'duplicate-layout' && headings.has(finding.headingLine)) &&
      !(finding.kind === 'trigger-conflict' && unused.has(tokenKey(finding)))
    ),
    ...competing
  ]
}

interface PreviewChange { line: number; before: string; after: string | null }
export type LayoutRepairKind = 'list-without-points' | 'no-effect-tag'
export type LayoutRepairToken = { line: number; column: number }
type LayoutRepairTarget = { headingLine: number; kind?: LayoutRepairKind; token?: LayoutRepairToken }
export type CompetingLayoutRepair = LayoutRepairTarget & { ok: true; text: string; lines: PreviewChange[] }
export type CompetingLayoutSave = LayoutRepairTarget & { before: string }
type RepairPlan = CompetingLayoutRepair | { ok: false; error: string }

const unavailable = { ok: false as const, error: 'The compiler’s layout tag could not be kept safely. Check the attributes in Markdown.' }

/** Preview exactly what the normal save will write, provided only the selected slide changes. */
export function planCompetingLayoutRepair(
  text: string, headingLine: number, kind?: LayoutRepairKind, token?: LayoutRepairToken
): RepairPlan {
  try {
    const slide = compilerFactsOf(text).slideLayouts.get(headingLine - 1)
    if (!slide) return unavailable
    const tags = kind === 'no-effect-tag'
      ? possiblyUnusedTags(slide).filter(candidate => token?.line === candidate.line + 1 && token.column === candidate.from + 1)
      : kind === 'list-without-points' ? listTagsWithoutPoints(slide) : shadowedLayoutTags(slide)
    if (!tags.length) return unavailable

    const edited = removeCompetingLayoutTags(text, slide, tags)
    const next = normalizePositions(edited, slide.headingLine)
    if (next === text) return unavailable
    const before = text.split('\n')
    const after = next.split('\n')
    const prefix = before.slice(0, slide.headingLine)
    const suffix = before.slice(slide.endLine)
    if (after.length <= prefix.length + suffix.length ||
        prefix.some((line, index) => line !== after[index]) ||
        suffix.some((line, index) => line !== after[after.length - suffix.length + index])) {
      return { ok: false, error: 'Saving would tidy lines outside this slide. Tidy the talk, then review the fix again.' }
    }
    const saveChange = outlineSaveChange(next, slide.headingLine)
    if (saveChange === 'ids') return { ok: false, error: 'Saving would add slide IDs. Save the talk, then review the fix again.' }
    if (saveChange !== null) return { ok: false, error: 'Saving would also change the outline’s text. Save the talk, then review the fix again.' }

    // Include the full span of the edit so moved attributes and removed blank lines are visible.
    let first = slide.headingLine
    let beforeEnd = slide.endLine
    let afterEnd = after.length - suffix.length
    while (first < beforeEnd && first < afterEnd && before[first] === after[first]) first += 1
    while (beforeEnd > first && afterEnd > first && before[beforeEnd - 1] === after[afterEnd - 1]) {
      beforeEnd -= 1
      afterEnd -= 1
    }
    return { ok: true, headingLine, text: next, ...(kind ? { kind } : {}), ...(token ? { token } : {}), lines: [{
      line: first + 1,
      before: before.slice(first, beforeEnd).join('\n'),
      after: afterEnd === first ? null : after.slice(first, afterEnd).join('\n')
    }] }
  } catch (error) {
    return error instanceof LayoutVerbError ? { ok: false, error: error.detail } : unavailable
  }
}
