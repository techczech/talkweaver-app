import { readSlides } from './insert-section.ts'
import { headingTitle, insertionPoint, placeRows, planScratchSlides, type ScratchSlideBlock } from './scratchpad-insert.ts'
import type { ProposalPlacement } from './sketch-proposals.ts'
import type { SlidePlace } from './slide-handling/place.ts'

export function planProposalInsert(text: string, fallback: SlidePlace, blocks: readonly ScratchSlideBlock[],
  targets: readonly (ProposalPlacement | undefined)[]): ReturnType<typeof planScratchSlides> {
  const { slides } = readSlides(text)
  const rows = new Map(placeRows(text).map(row => [row.line, row]))
  const groups = new Map<string, { place: SlidePlace; at: number; level: number; indices: number[] }>()
  for (const [index, target] of targets.entries()) {
    let place = fallback
    if (target?.after) {
      const byId = slides.filter(slide => slide.id === target.after)
      const matches = byId.length ? byId : slides.filter(slide => rows.get(slide.line + 1)?.title === target.after)
      const row = matches.length === 1 ? rows.get(matches[0].line + 1) : undefined
      if (row) place = { kind: 'after', line: row.line, title: row.title }
    } else if (target?.section) {
      const matches = [...rows.values()].filter(row => row.level === 2 && row.title === target.section)
      if (matches.length === 1) place = { kind: 'endOfSection', line: matches[0].line, title: matches[0].title }
    }
    const point = insertionPoint(text, place)
    if (!point.ok) return point
    const key = `${point.at}:${point.level}`
    let group = groups.get(key)
    if (!group) {
      group = { place, at: point.at, level: point.level, indices: [] }
      groups.set(key, group)
    }
    group.indices.push(index)
  }

  // Work upwards through the original anchors. When a section and its last slide share a
  // boundary, add the shallower group first so the deeper group remains inside its parent.
  let current = text
  const lines: number[] = []
  let selectionLines: number[] = []
  for (const group of [...groups.values()].sort((a, b) => b.at - a.at || a.level - b.level)) {
    const result = planScratchSlides(current, group.place, group.indices.map(index => blocks[index]), { freshIds: true, stampMissingIds: true })
    if (!result.ok) return result
    const shift = result.text.split('\n').length - current.split('\n').length
    for (const [index, line] of lines.entries()) if (line >= result.lines[0]) lines[index] = line + shift
    selectionLines = [...selectionLines.map(line => line >= result.lines[0] ? line + shift : line), ...result.selectionLines]
    group.indices.forEach((index, i) => { lines[index] = result.lines[i] })
    current = result.text
  }
  selectionLines.sort((a, b) => a - b)
  const last = Math.max(...lines)
  if (!Number.isFinite(last)) return { ok: false, error: 'Choose slides to add.' }
  return { ok: true, text: current, lines, selectionLines, lastPlace: { kind: 'after', line: last, afterSubtree: true, title: headingTitle(current.split('\n')[last - 1]) } }
}
