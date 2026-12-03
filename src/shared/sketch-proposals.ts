// File-only proposals use slide Markdown. Ordinary sketches still use the prose breakdown.
import { isMarkdownFenceClosingLine, parseMarkdownFenceOpeningLine } from '../../compiler/scripts/lib/03-object-token.mjs'
import { blankHtmlComments } from '../../compiler/scripts/lib/html-comments.mjs'
import { listSlideBlocks } from '../../compiler/scripts/lib/slide-blocks.mjs'
import { TRIGGER_ONLY_RE, resolveSlideId, slideIdsInPrelude } from '../../compiler/scripts/lib/slide-id.mjs'
import { readOutline } from './insert-section.ts'
import { headingTitle } from './slide-handling/place.ts'
import { breakdownChoices, planSketch } from './sketch-breakdown.ts'
import { sketchSlideMarkdown } from './sketch-apply.ts'

export interface ProposalPlacement { after?: string; section?: string }
export interface FileProposal extends ProposalPlacement { key: string; title: string; markdown: string; sourceId?: string }

const afterLine = /^\s*<!--\s*after:\s*(.+?)\s*-->\s*$/i
const idToken = /\{id=[A-Za-z0-9_-]+\}/g

function withoutComments(lines: string[]): string[] {
  return blankHtmlComments(lines.join('\n')).split('\n')
}

export function withoutSlideIds(lines: string[], visible = withoutComments(lines)): string[] {
  for (const { start, end } of listSlideBlocks(visible.join('\n'))) {
    for (const line of new Set(slideIdsInPrelude(visible, start, end).map(entry => entry.line))) {
      lines[line] = lines[line].replace(idToken, '').trimEnd()
    }
  }
  return lines
}

function legacyMarkdownFence(lines: string[], visible: string[]): { lines: string[]; read: ReturnType<typeof readOutline> } | undefined {
  // Scan each line once. Only inspect completed Markdown fences for a legacy proposal.
  let opening: ReturnType<typeof parseMarkdownFenceOpeningLine> = null
  let start = 0
  let found: { lines: string[]; read: ReturnType<typeof readOutline> } | undefined
  for (const [index, line] of visible.entries()) {
    if (!opening) {
      opening = parseMarkdownFenceOpeningLine(line)
      start = index + 1
    } else if (isMarkdownFenceClosingLine(line, opening)) {
      if (/^(?:markdown|md)$/i.test(opening.info)) {
        const body = lines.slice(start, index)
        const read = readOutline(visible.slice(start, index).join('\n'))
        if (read.levels.includes(3)) {
          if (found) return undefined
          found = { lines: body, read }
        }
      }
      opening = null
    }
  }
  return found
}

export function isAgentProposalName(name: string): boolean {
  return /^agent-proposal-.+\.md$/i.test(name)
}

export function fileProposals(text: string, name: string): FileProposal[] {
  const named = isAgentProposalName(name)
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!/^###[ \t]+\S/m.test(source)) return []
  const visible = blankHtmlComments(source)
  if (visible.includes('<!--')) return []
  let lines = source.split('\n')
  let read = readOutline(visible)
  if (named && !read.levels.includes(3)) {
    const fenced = legacyMarkdownFence(lines, visible.split('\n'))
    if (!fenced) return []
    lines = fenced.lines
    read = fenced.read
  }
  if (read.openComment || read.openFence || !read.levels.includes(3)) return []
  const { levels, bodyStart } = read
  const heads = levels.flatMap((level, index) => level > 0 && level <= 3 ? [index] : [])
  const nonMetadata = (chunk: string[]): boolean => withoutComments(chunk).some(line => line.trim() && !TRIGGER_ONLY_RE.test(line))
  if (!named && nonMetadata(lines.slice(bodyStart, heads[0]))) return []
  const slides: FileProposal[] = []
  const occurrences = new Map<string, number>()
  let section: string | undefined
  let groupAfter: string | undefined
  let deckAfter: string | undefined
  for (const [i, start] of heads.entries()) {
    const block = lines.slice(start, heads[i + 1])
    const firstBody = block.findIndex((line, index) => index > 0 && line.trim() !== '')
    const after = firstBody < 0 ? undefined : afterLine.exec(block[firstBody])?.[1].trim()
    if (after) block.splice(firstBody, 1)
    const level = levels[start]
    if (level <= 2) {
      if (!named && nonMetadata(block.slice(1))) return []
      if (level === 1) {
        section = undefined
        deckAfter = after
        groupAfter = undefined
      } else {
        section = headingTitle(block[0])
        groupAfter = after
      }
      continue
    }
    const title = headingTitle(block[0])
    const occurrence = (occurrences.get(title) ?? 0) + 1
    occurrences.set(title, occurrence)
    // The compiler uses real child headings for columns, comparisons and other layouts.
    const visibleBlock = withoutComments(block)
    const sourceId = resolveSlideId(visibleBlock, 0, visibleBlock.length)?.id
    const markdown = withoutSlideIds(block, visibleBlock).join('\n').trimEnd()
    slides.push({ key: JSON.stringify([title, occurrence]), title, markdown, sourceId, after: after ?? groupAfter ?? deckAfter, section })
  }
  return slides
}

export function firstSketchSlide(text: string): string | undefined {
  const kind = breakdownChoices(text)[0]
  const first = planSketch(text, kind).slides[0] ?? planSketch(text, 'one').slides[0]
  return first && sketchSlideMarkdown(first)
}
