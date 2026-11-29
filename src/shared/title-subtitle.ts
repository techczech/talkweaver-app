import { segmentInlineSource } from '../../compiler/scripts/lib/00-inline-protection.mjs'
import { parseHeadingAttrs } from '../../compiler/scripts/lib/02-triggers-layout.mjs'
import { headingLevelsOfText } from './heading-lines.ts'
import { talkTitleIndex } from './talk-title.ts'

export const SPLIT_TALK_TITLE_LABEL = 'Split into title and subtitle'

export function splitTalkTitle(value: string): { title: string; subtitle: string } | null {
  // A leading icon shortcode is part of the title, as are any later colons in the subtitle.
  const icon = value.match(/^\s*:[\w+-]+:[ \t]+/)?.[0] ?? ''
  for (const segment of segmentInlineSource(value)) {
    if (segment.kind !== 'text') continue
    for (let index = Math.max(segment.from, icon.length); index < segment.to; index++) {
      if (value[index] !== ':' || value.startsWith('://', index) ||
          (/\d/.test(value[index - 1] ?? '') && /\d/.test(value[index + 1] ?? ''))) continue
      const title = value.slice(0, index).trim()
      const subtitle = value.slice(index + 1).trim()
      if (title && subtitle) return { title, subtitle }
    }
  }
  return null
}

export function talkHeading(text: string): { line: number; title: string; from: number; to: number } | null {
  const lines = text.split('\n')
  const index = talkTitleIndex(lines, headingLevelsOfText(text, lines))
  if (index < 0) return null
  const source = lines[index]
  const prefix = source.match(/^#[ \t]+(?::[\w+-]+:[ \t]+)?/)?.[0]
  if (!prefix) return null
  const title = parseHeadingAttrs(source.slice(prefix.length)).title
  return title ? { line: index + 1, title, from: prefix.length, to: prefix.length + title.length } : null
}

export function withTalkHeading(text: string, title: string, expected?: string): string {
  const heading = talkHeading(text)
  if (!heading || (expected !== undefined && heading.title !== expected)) return text
  let start = 0
  for (let line = 1; line < heading.line; line++) start = text.indexOf('\n', start) + 1
  return text.slice(0, start + heading.from) + title + text.slice(start + heading.to)
}
