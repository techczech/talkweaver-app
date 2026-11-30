import { listItemIconTokenSpanAt } from '../../../../compiler/scripts/lib/03-markdown-lexer-core.mjs'
import { authoredLayoutDecision } from '../../../../compiler/scripts/lib/authored-layout.mjs'
import { headingBraceGroups, parseHeadingAttrs } from '../../../../compiler/scripts/lib/02-triggers-layout.mjs'
import { imageSyntaxIsAudio } from '../../../../compiler/scripts/lib/image-line-rules.mjs'
import { isCaptureViewsMarker } from '../../../../compiler/scripts/lib/live-page-capture-markup.mjs'
import { closedHtmlComments } from '../../../../compiler/scripts/lib/outline-regions.mjs'
import { tableCellParts } from '../../../../compiler/scripts/lib/table-markup.mjs'
import { extractImageRefs } from '../../../shared/slide-handling/image-refs.ts'
import { compilerFactsOf, type IconKeyNormaliser } from '../../../shared/plain-view-compiler-facts.ts'
import { logicalTriggerBlockAfterHeading, TRIGGER_LINE_RE } from '../../../shared/trigger-line.ts'
import { detectOutlineObjects, type ObjectBlock } from '../extensions/objectBlocks/detect.ts'

export type SearchKind =
  | 'title' | 'body' | 'notes' | 'table' | 'picture-description' | 'picture-caption'
  | 'picture-file' | 'picture-ocr' | 'mindmap' | 'chart' | 'chat' | 'poll' | 'embed' | 'comment'

export type Range = { from: number; to: number }
export type SearchField = {
  kind: SearchKind
  text: string
  range: Range
  editable: boolean
  row?: number
  rowAfter?: string
  rowBefore?: string
  picture?: string
  delimiter?: RegExp
  protectedRanges?: readonly Range[]
  contrast?: boolean
  poll?: boolean
}

const WIDGET_FIELDS: Partial<Record<ObjectBlock['kind'], SearchKind>> = {
  mindmap: 'mindmap', 'chart': 'chart', barchart: 'chart', piechart: 'chart', linechart: 'chart',
  chat: 'chat', terminal: 'chat', trace: 'chat'
}
const LIST = /^\s*(?:[-*+]|\d+[.)])\s+/
const PIPE = /(?<!\\)\|/g
// Until the catalogue arrives, a name-shaped token may be an icon. Literal sets stay visible.
export const possibleSearchIcon: IconKeyNormaliser = key => /^(?:(?:lucide|svgl|tabler):)?[\w-]+$/.test(key) ? key : null
const EMBED_TAG = /<(?:iframe|object|embed)\b(?:"[^"]*"|'[^']*'|[^"'>])*>/gi
const ATTR = /\s(src|data|title|alt)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi

const HEADING = /^\s*#{1,6}[ \t]+/
const HTML_TAG = /<\/?[A-Za-z][\w:.-]*(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'<>])*>/g
const IMAGE_OPTIONS = /^(?:[ \t]*\{[^{}\r\n]*\})+/
const REFERENCE_LINK = /^[ \t]*(?:>[ \t]*)*(?:(?:[-+*]|\d+[.)])[ \t]+)?\[(?:\\[^\r\n]|[^\[\]\\\r\n])+\]:[ \t]*(?:\r?\n[ \t]*)?\S[^\r\n]*/gm
const BARE_URL = /\bhttps?:\/\/[^\s<>"'`]+/gi
const BRACE_TEXT = /\{[^{}\r\n]*\}/g
const HTML_ENTITY = /&(?:[A-Za-z][A-Za-z0-9]*|#\d+|#[xX][0-9a-fA-F]+);/g

/** Include the destination's separator and closing bracket, even for nested URL parentheses. */
function linkDestinations(source: string): Range[] {
  const ranges: Range[] = []
  const open = /\]\s*\(\s*/g
  for (let match = open.exec(source); match; match = open.exec(source)) {
    let cursor = open.lastIndex
    let depth = 1
    let delimiter = source[cursor] === '<' ? '>' : ''
    if (delimiter) cursor++
    while (cursor < source.length && depth > 0 && !/[\r\n]/.test(source[cursor])) {
      const char = source[cursor++]
      if (char === '\\' && cursor < source.length && !/[\r\n]/.test(source[cursor])) { cursor++; continue }
      if (delimiter) {
        if (char === delimiter) delimiter = ''
      } else if ((char === '"' || char === "'") && /[ \t]/.test(source[cursor - 2] ?? '')) {
        delimiter = char
      } else if (char === '(') depth++
      else if (char === ')') depth--
    }
    ranges.push({ from: match.index, to: cursor })
    open.lastIndex = cursor
  }
  return ranges
}

export function trailingSearchAttributes(raw: string): ReturnType<typeof headingBraceGroups> {
  return headingBraceGroups(raw).filter(group => {
    if (!group.authored) return false
    const { attrs, warnings } = parseHeadingAttrs(raw.slice(group.start, group.end))
    return Object.keys(attrs).some(key => !warnings.includes('unknown-trigger:' + key))
  })
}

function excludeTrailingGroups(
  raw: string, start: number, excluded: Range[], list: boolean, resolveIcon: IconKeyNormaliser
): void {
  const urls = /https?:\/\//i.test(raw) ? [...raw.matchAll(BARE_URL)] : []
  const exclude = (from: number, to: number): void => {
    if (!urls.some(url => url.index <= from && from < url.index + url[0].length)) {
      excluded.push({ from: start + from, to: start + to })
    }
  }
  for (const group of trailingSearchAttributes(raw)) exclude(group.start, group.end)
  if (list) {
    const token = listItemIconTokenSpanAt(raw, resolveIcon)
    if (token) exclude(token.tokenFrom, token.tokenTo)
  }
}

function fileName(ref: string): string {
  return ref.split(/[?#]/)[0].split(/[/\\]/).at(-1) ?? ''
}

function pictureFields(markup: string, start: number, put: (field: SearchField) => void): void {
  const attrs = markup.startsWith('<') ? [...markup.matchAll(ATTR)] : []
  const refs = extractImageRefs(markup).filter(({ ref, kind }) => kind === 'picture' && !imageSyntaxIsAudio(ref))
  if (!refs.length) return
  for (const { ref } of refs) {
    const name = fileName(ref)
    const src = attrs.find(attr => attr[1].toLowerCase() === 'src')
    const destination = src ? src.index + src[0].indexOf('=') + 1
      : markup.startsWith('![[') ? 3 : markup.indexOf('](') + 2
    const where = markup.indexOf(name, destination + Math.max(0, ref.split(/[?#]/)[0].lastIndexOf(name)))
    const range = where >= 0 ? { from: start + where, to: start + where + name.length }
      : { from: start, to: start + markup.length }
    put({ kind: 'picture-file', text: name, range, editable: false, picture: ref })
    put({ kind: 'picture-ocr', text: '', range: { from: start, to: start + markup.length }, editable: false, picture: ref })
  }
  const md = /^!\[([^\]]*)\]\((.*)\)$/.exec(markup)
  if (md) {
    const [, alt, destination] = md
    put({ kind: 'picture-description', text: alt, picture: refs[0].ref, range: { from: start + 2, to: start + 2 + alt.length }, editable: !alt.match(HTML_TAG), delimiter: /[\[\]]/ })
    const caption = /\s+(?:"([^"]*)"|'([^']*)')$/.exec(destination)
    if (caption) {
      const text = caption[1] ?? caption[2]
      const from = start + markup.length - text.length - 2
      put({ kind: 'picture-caption', text, range: { from, to: from + text.length }, editable: !text.match(HTML_TAG), delimiter: caption[1] != null ? /["\)]/ : /['\)]/ })
    }
  }
  for (const match of attrs) {
    if (match[1].toLowerCase() !== 'alt' && match[1].toLowerCase() !== 'title') continue
    const text = match[2] ?? match[3] ?? match[4]
    const from = start + match.index + match[0].length - text.length - (match[4] == null ? 1 : 0)
    put({
      kind: match[1].toLowerCase() === 'alt' ? 'picture-description' : 'picture-caption', picture: refs[0].ref,
      text, range: { from, to: from + text.length }, editable: false
    })
  }
}

/** Parse an authored slide once, keeping its spans relative so moves and edits above it are cheap. */
export function slideSearchFields(source: string, resolveIcon: IconKeyNormaliser = possibleSearchIcon): SearchField[] {
  const fields: SearchField[] = []
  const comments = [...closedHtmlComments(source)]
  const markup = [
    ...Array.from(source.matchAll(HTML_TAG), tag => ({ from: tag.index, to: tag.index + tag[0].length })),
    ...Array.from(source.matchAll(REFERENCE_LINK), definition => ({
      from: definition.index, to: definition.index + definition[0].length
    })),
    ...linkDestinations(source)
  ].sort((a, b) => a.from - b.from)
  const { blocks } = detectOutlineObjects(source, false, false)
  const bodyBlocks = blocks.filter(block => block.kind !== 'comment')
  const put = (field: SearchField): void => {
    if (!field.text.trim() && !field.picture) return
    if (!field.editable) { fields.push(field); return }
    const urls = [...field.text.matchAll(BARE_URL)]
    const protectedRanges = [
      ...urls,
      // The pipe table compiler treats bare braces as cell text, without a legacy icon spelling.
      ...(field.kind === 'table' && field.rowBefore !== undefined ? [] : field.text.matchAll(BRACE_TEXT))
    ].map(match => ({ from: field.range.from + match.index, to: field.range.from + match.index + match[0].length }))
    field = { ...field, contrast, poll, ...(protectedRanges.length ? { protectedRanges } : {}) }
    if (!field.text.includes('&')) { fields.push(field); return }

    // An entity belongs to the source spelling. Index the visible runs on either side,
    // including in picture text and comments, which bypass the ordinary line exclusions.
    const putPart = (from: number, to: number): void => {
      const text = field.text.slice(from, to)
      if (!text.trim()) return
      fields.push({
        ...field, text, range: { from: field.range.from + from, to: field.range.from + to },
        rowBefore: field.rowBefore === undefined ? undefined : field.rowBefore + field.text.slice(0, from),
        rowAfter: field.rowAfter === undefined ? undefined : field.text.slice(to) + field.rowAfter
      })
    }
    let from = 0
    for (const entity of field.text.matchAll(HTML_ENTITY)) {
      if (urls.some(url => url.index <= entity.index && entity.index < url.index + url[0].length)) continue
      putPart(from, entity.index)
      from = entity.index + entity[0].length
    }
    if (from === 0) fields.push(field)
    else putPart(from, field.text.length)
  }
  let commentAt = 0
  let markupAt = 0
  let blockAt = 0
  let tableRow = 0
  let tableDivider = -1
  let lastTable: ObjectBlock | undefined
  const columnRows = new Map<number, number>()
  const lines = source.split('\n')
  const trigger = logicalTriggerBlockAfterHeading(lines, 0)?.line ?? ''
  const { attrs } = parseHeadingAttrs((lines[0] ?? '') + ' ' + trigger)
  const poll = Boolean(attrs.poll)
  const contrast = authoredLayoutDecision(attrs)?.layout === 'contrast'
  let inlineTable: Range | undefined
  // The object cards recognise a table trigger on its own line. The compiler
  // also takes the first list when the trigger is written on the heading.
  if (attrs.layout === 'table' && !bodyBlocks.some(block => block.kind === 'trigger-table')) {
    const list = compilerFactsOf(source).lexedBlocks().find(block => block.type === 'list')
    if (list && list.firstLine > 0 && list.lastLine >= list.firstLine) {
      inlineTable = {
        from: lines.slice(0, list.firstLine).join('\n').length + 1,
        to: lines.slice(0, list.lastLine + 1).join('\n').length
      }
    }
  }
  let pollListSeen = false
  let pollListEnded = false

  for (const line of source.matchAll(/[^\r\n]+/g)) {
    const start = line.index
    const end = start + line[0].length
    while (commentAt < comments.length && comments[commentAt].to <= start) commentAt++
    while (blockAt < bodyBlocks.length && bodyBlocks[blockAt].to <= start) blockAt++
    const block = bodyBlocks[blockAt]?.from <= start ? bodyBlocks[blockAt] : undefined
    const excluded: Range[] = []
    for (let i = commentAt; i < comments.length && comments[i].from < end; i++) {
      excluded.push(comments[i])
    }
    // Hide comments before recognising other markup, preserving all offsets.
    let raw = line[0]
    for (const { from, to } of excluded) {
      const a = Math.max(from - start, 0), b = Math.min(to - start, raw.length)
      raw = raw.slice(0, a) + ' '.repeat(b - a) + raw.slice(b)
    }
    while (markupAt < markup.length && markup[markupAt].to <= start) markupAt++
    for (let i = markupAt; i < markup.length && markup[i].from < end; i++) excluded.push(markup[i])
    const listTable = block?.kind === 'trigger-table' ? block
      : inlineTable && inlineTable.from <= start && start < inlineTable.to ? inlineTable : undefined
    const prefix = LIST.exec(raw)
    if (block?.kind !== 'gfm-table' && !listTable) {
      excludeTrailingGroups(raw, start, excluded, Boolean(prefix), resolveIcon)
      if (contrast && prefix) {
        const separator = raw.indexOf('::')
        if (separator !== -1) excludeTrailingGroups(raw.slice(0, separator), start, excluded, true, resolveIcon)
      }
    }
    const heading = HEADING.exec(raw)
    if (heading) excluded.push({ from: start, to: start + heading[0].length })
    const add = (kind: SearchKind, from: number, to: number, extra: Partial<SearchField> = {}): void => {
      // Split around nested comments or markup. Search/Replace cannot straddle an excluded byte.
      let cursor = from
      const save = (a: number, b: number): void => put({
        kind, text: source.slice(a, b), range: { from: a, to: b }, editable: kind !== 'embed', ...extra
      })
      for (const cut of excluded) {
        if (cut.to <= cursor || cut.from >= to) continue
        if (cursor < cut.from) save(cursor, cut.from)
        cursor = cut.to
      }
      if (cursor < to) save(cursor, to)
    }
    const addTableCell = (from: number, to: number, extra: Partial<SearchField>): void => {
      // The table renderer decodes <br> to whitespace. Keep the source offsets
      // while giving the cell parser the same token boundaries.
      const cell = raw.slice(from, to).replace(/<br\s*\/?>/gi, tag => ' '.repeat(tag.length))
      for (const token of tableCellParts(cell, listTable ? resolveIcon : undefined).tokens) {
        excluded.push({ from: start + from + token.from, to: start + from + token.to })
      }
      excluded.sort((a, b) => a.from - b.from)
      add('table', start + from, start + to, extra)
    }
    if (!raw.trim() || TRIGGER_LINE_RE.test(raw.trim())) continue
    if (/^\s*(?::::(?:notes)?\s*$|(?:\x60{3,}|~{3,}))/.test(raw) && !block) continue
    if (block?.bodyFrom != null && (start < block.bodyFrom || start > (block.bodyTo ?? -1))) continue
    if (block?.kind === 'code' && /^(?:html|svg)$/i.test(block.info ?? '')) continue
    if (block?.kind === 'svg') continue

    excluded.sort((a, b) => a.from - b.from)

    // Dedicated page cards can include saved views. The destination stays read-only.
    if (block?.embed && start === block.from) {
      const ref = block.embed.src
      const at = raw.indexOf(ref, raw.includes(': ') ? raw.indexOf(': ') + 2 : 0)
      if (at >= 0) add('embed', start + at, start + at + ref.length)
      continue
    }

    if (raw.includes('![') || raw.includes('<')) {
      for (const image of raw.matchAll(/!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\(\s*(?:<[^>\n]*>|[^)\n]*?)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)|<img\b(?:"[^"]*"|'[^']*'|[^"'>])*>/gi)) {
        const from = start + image.index
        // An image-like string inside another tag, attribute group or link is markup.
        if (excluded.some(range => range.from < from && from < range.to)) continue
        pictureFields(image[0], from, put)
        const end = image.index + image[0].length
        const options = IMAGE_OPTIONS.exec(raw.slice(end))
        excluded.push({ from, to: start + end + (options?.[0].length ?? 0) })
      }
      for (const embed of raw.matchAll(EMBED_TAG)) {
        const from = start + embed.index
        if (excluded.some(range => range.from < from && from < range.to)) continue
        for (const match of embed[0].matchAll(ATTR)) {
          const text = match[2] ?? match[3] ?? match[4]
          const at = from + match.index + match[0].length - text.length - (match[4] == null ? 1 : 0)
          put({ kind: 'embed', text, range: { from: at, to: at + text.length }, editable: false })
        }
        excluded.push({ from, to: from + embed[0].length })
      }
      excluded.sort((a, b) => a.from - b.from)
    }
    if (start === 0 && heading) {
      const title = parseHeadingAttrs(raw.slice(heading[0].length)).title
      add('title', heading[0].length, heading[0].length + title.length, { delimiter: /[{}]/ })
      continue
    }
    if (block?.kind === 'gfm-table') {
      if (lastTable !== block) {
        tableRow = 0
        lastTable = block
        tableDivider = source.indexOf('\n', block.from) + 1
      }
      if (start === tableDivider) continue
      tableRow++
      const pipes = [...raw.matchAll(PIPE)].map(p => p.index)
      for (let i = 0; i < pipes.length; i++) {
        const from = pipes[i] + 1
        const to = pipes[i + 1] ?? raw.length
        addTableCell(from, to, {
          row: tableRow, rowBefore: raw.slice(0, from), rowAfter: raw.slice(to), delimiter: /\|/
        })
      }
      continue
    }
    if (listTable) {
      if (!prefix) continue
      const row = /^\s/.test(raw) ? (columnRows.get(listTable.from) ?? 1) + 1 : 1
      columnRows.set(listTable.from, row)
      addTableCell(prefix[0].length, raw.length, { row })
      continue
    }
    if (block?.kind === 'notes') {
      add('notes', start, end, { delimiter: /:::/ })
      continue
    }
    if (block?.kind === 'embed' || block?.kind === 'picture') continue
    const widget = block ? WIDGET_FIELDS[block.kind] : undefined
    if (widget) {
      add(widget, start + (prefix?.[0].length ?? 0), end, { delimiter: /[\x60~]{3}/ })
      continue
    }
    const labels = poll && /^\s*\[(?:scale|categories)\s*:\s*([^\]]*)\]\s*$/i.exec(raw)
    if (labels) {
      const at = start + raw.indexOf(labels[1], raw.indexOf(':') + 1)
      add('poll', at, at + labels[1].length, { delimiter: /[\],]/ })
      continue
    }
    if (poll && prefix && !pollListEnded) {
      pollListSeen = true
      add('poll', start + prefix[0].length, end)
      continue
    }
    if (pollListSeen && !prefix) pollListEnded = true
    add('body', start + (prefix?.[0].length ?? 0), end)
  }

  for (const { from, to } of comments) {
    const editable = !isCaptureViewsMarker(source.slice(from, to))
    const range = { from: from + 4, to: to - 3 }
    put({ kind: 'comment', text: source.slice(range.from, range.to), range, editable, delimiter: /<!--|-->/ })
  }
  return fields.sort((a, b) => a.range.from - b.range.from)
}
