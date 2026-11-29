import { readSlides } from './insert-section.ts'
import { applyLayoutSelection, logicalTriggerBlockAfterHeading, parseTriggerGroups } from './trigger-line.ts'

export type SlideTextKind = 'slide' | 'section' | 'subsection'

export const SLIDE_TEXT_KINDS: ReadonlyArray<{
  kind: SlideTextKind; name: string; action: string; note: string
}> = [
  { kind: 'slide', name: 'Slide', action: 'Make it an ordinary slide', note: 'Any slides it currently opens move up to sit beside it.' },
  { kind: 'section', name: 'Section', action: 'Make it a section', note: 'This slide will open a section.' },
  { kind: 'subsection', name: 'Subsection', action: 'Make it a subsection', note: 'It opens a subsection within the current section. Deeper slides below it belong to the subsection.' }
]

export function sectionKindNote(planned: string, line: number, compiledLines: readonly (number | null)[]): string {
  const { slides } = readSlides(planned)
  const owner = slides.findIndex(slide => slide.line === line - 1)
  const count = slides.slice(owner + 1).filter(slide => slide.ancestors.includes(owner) && compiledLines.includes(slide.line + 1)).length
  if (count === 0) return 'This slide will open a section of its own.'
  return `This slide will open a section containing ${count} following slide${count === 1 ? '' : 's'}.`
}

type RoleRow = { slide_id?: unknown; role?: unknown }

export function slideKindPreservesOtherRoles(before: readonly RoleRow[], after: readonly RoleRow[], id: string): boolean {
  return before.length === after.length && before.some(row => row.slide_id === id) &&
    before.every((row, index) => row.slide_id === after[index].slide_id &&
      (row.slide_id === id || row.role === after[index].role))
}

function withoutKind(line: string, replacingRole: boolean): string {
  const removeModifiers = parseTriggerGroups(line).map(token => token.raw).filter(raw =>
    raw === 'sub' || /^role=(?:section-title|subsection-title)$/i.test(raw) ||
    (replacingRole && /^role=/i.test(raw)))
  return removeModifiers.length ? applyLayoutSelection(line, { modifiers: [], removeModifiers }) : line
}

/** Change the heading's kind in place, preserving every slide's own text, objects, notes and ID. */
export function setSlideTextKind(text: string, line: number, kind: SlideTextKind): string | null {
  const before = readSlides(text)
  const index = before.slides.findIndex(slide => slide.line === line - 1)
  const current = before.slides[index]
  if (!current) return null
  if (kind === 'subsection' && !before.slides.slice(0, index).some(slide => slide.level === 2)) return null

  const lines = text.split('\n')
  const depth = kind === 'section' ? 2 : kind === 'subsection' ? 3 : Math.max(3, current.level)
  const trigger = logicalTriggerBlockAfterHeading(lines, current.line)
  const replacingRole = kind !== 'slide'
  const role = kind === 'section' ? 'section-title' : 'subsection-title'
  lines[current.line] = withoutKind('#'.repeat(depth) + lines[current.line].slice(current.level), replacingRole)
  if (trigger) {
    for (let at = trigger.start; at < trigger.end; at++) lines[at] = withoutKind(lines[at], replacingRole)
    if (replacingRole) {
      const first = lines[trigger.start]
      lines[trigger.start] = first.replace(/\r?$/, ending => ' {role=' + role + '}' + ending)
    }
  } else if (replacingRole) {
    const heading = lines[current.line]
    lines[current.line] = heading.replace(/\r?$/, ending => ' {role=' + role + '}' + ending)
  }

  if (kind === 'slide') {
    // Make the former section's children siblings of this slide. Keep each child's own subtree.
    for (let at = index + 1; at < before.slides.length; at++) {
      const child = before.slides[at]
      const within = child.ancestors.indexOf(index)
      if (within < 0) break
      const root = child.ancestors[within + 1] ?? at
      const delta = depth - before.slides[root].level
      const level = child.level + delta
      if (level > 6) return null
      lines[child.line] = '#'.repeat(level) + lines[child.line].slice(child.level)
    }
  }

  const written = lines.join('\n')
  const after = readSlides(written)
  if (after.deckTitle !== before.deckTitle || after.preamble !== before.preamble ||
      after.slides.length !== before.slides.length || after.slides.some((next, at) => {
        const previous = before.slides[at]
        return next.id !== previous.id || next.title !== previous.title ||
          next.content !== previous.content || next.notes !== previous.notes ||
          (at !== index && next.attrs !== previous.attrs)
      })) return null
  return written
}
