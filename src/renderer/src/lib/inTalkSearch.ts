import { RE2JS } from 're2js'
import { headingBraceGroups, parseHeadingAttrs } from '../../../../compiler/scripts/lib/02-triggers-layout.mjs'
import { listItemIconTokenSpanAt, paragraphIconTokenAt } from '../../../../compiler/scripts/lib/03-markdown-lexer-core.mjs'
import { splitTableRow, tableCellParts } from '../../../../compiler/scripts/lib/table-markup.mjs'
import { blankHtmlComments } from '../../../../compiler/scripts/lib/html-comments.mjs'
import { type IconKeyNormaliser } from '../../../shared/plain-view-compiler-facts.ts'
import { readOutlineObjectRegions } from '../../../shared/objects/outline-object-regions.ts'
import { highlightTerms, isEmptyQuery, parseQuery, type SlideQuery } from '../../../shared/slide-handling/query.ts'
import { TRIGGER_LINE_RE } from '../../../shared/trigger-line.ts'
import { possibleSearchIcon, slideSearchFields, trailingSearchAttributes, type Range, type SearchField, type SearchKind } from './inTalkSearchFields.ts'

export const STALE_TALK_SEARCH = 'Search again — the talk changed.'

export const SEARCH_LOCATION: Record<SearchKind, string> = {
  title: 'In the title', body: 'In the slide text', notes: 'In the notes', table: 'In a table',
  'picture-description': 'In a picture · description', 'picture-caption': 'In a picture · caption',
  'picture-file': 'In a picture · file name', 'picture-ocr': 'In a picture · text in the picture',
  mindmap: 'In a mindmap', chart: 'In a chart', chat: 'In a chat simulation', poll: 'In a poll',
  embed: 'In an embedded page', comment: 'In a comment'
}

export type SearchSlide = { line: number; title: string }
export type TalkSearchHit = {
  slide: SearchSlide
  kind: SearchKind
  row?: number
  picture?: string
  /** Source range used to reveal the hit, or its carrier if it has no source text. */
  anchor: Range
  edit: Range | null
  context: { before: string; match: string; after: string }
  /** Shared field text (or table row), with offsets into it for the detailed results. */
  contextLine: { text: string; from: number; to: number }
}

type MatchText = { value: string; offsets?: number[] }
type IndexedField = SearchField & { folded: MatchText; exact: MatchText }
export type TalkSearchOptions = { matchCase?: boolean; wholeWord?: boolean; regex?: boolean }
type IndexedSlide = { slide: SearchSlide; offset: number; fields: readonly IndexedField[] }
type ReadonlyFields = ReadonlyMap<string, string>
type WidgetTitles = ReadonlyMap<number, string>
const NO_PICTURES: ReadonlyFields = new Map()
const NO_TITLES: WidgetTitles = new Map()
const normalize = (text: string, matchCase: boolean): string => {
  const nfc = text.normalize('NFC')
  return matchCase ? nfc : nfc.toLowerCase()
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function matchText(text: string, normalized: string, matchCase: boolean): MatchText {
  if (normalized.length === text.length && text === text.normalize('NFC')) return { value: normalized }

  // NFC can collapse a typed accent and lowercasing can expand a character. Preserve editor offsets.
  const offsets: number[] = []
  let shaped = ''
  for (const { segment, index } of graphemes.segment(text)) {
    const next = normalize(segment, matchCase)
    for (let k = 0; k < next.length; k++) offsets.push(index + (next === segment ? k : 0))
    shaped += next
  }
  offsets.push(text.length)
  return { value: shaped, offsets }
}

function prepare(field: SearchField): IndexedField {
  const nfc = field.text.normalize('NFC')
  return { ...field, folded: matchText(field.text, nfc.toLowerCase(), false), exact: matchText(field.text, nfc, true) }
}

const WORD_END = /[\p{L}\p{M}\p{N}\p{Pc}]$/u
const WORD_START = /^[\p{L}\p{M}\p{N}\p{Pc}]/u

function hasWordBoundaries(text: string, from: number, to: number): boolean {
  return !WORD_END.test(text.slice(0, from)) && !WORD_START.test(text.slice(to))
}

function findTerm(text: string, term: string, start: number, wholeWord: boolean): number {
  let at = text.indexOf(term, start)
  if (!wholeWord) return at
  while (at >= 0) {
    if (hasWordBoundaries(text, at, at + term.length)) return at
    at = text.indexOf(term, at + 1)
  }
  return -1
}

function inScope(kind: SearchKind, scope: SlideQuery['scope']): boolean {
  const picture = kind.startsWith('picture-')
  const widget = kind === 'embed' || kind === 'mindmap' || kind === 'chart' || kind === 'chat' || kind === 'poll'
  return scope === 'all' || (scope === 'title' && kind === 'title') || (scope === 'image' && picture)
    || (scope === 'widget' && widget) || (scope === 'body' && !picture && kind !== 'title' && kind !== 'notes')
}

export interface TalkSearchRun {
  query: SlideQuery
  active: boolean
  error?: string
  hits: readonly TalkSearchHit[]
  /** Heading lines in source order. Also handles type/talk filters with no text term. */
  order: readonly number[]
}

type Captures = { values: (string | undefined)[]; groups?: Record<string, string | undefined> }
type Editable = { field: IndexedField; fieldFrom: number; range: Range; match?: Captures }
type ReplacementEdit = Range & { value: string; field: IndexedField }
type MatchPosition = { at: number; term: string; match?: Captures }

function regexPositions(field: IndexedField, pattern: RE2JS, wholeWord: boolean): MatchPosition[] {
  const { value, offsets } = field.exact
  const positions: MatchPosition[] = []
  const matcher = pattern.matcher(value)
  const names = Object.entries(pattern.namedGroups())
  while (matcher.find()) {
    const at = matcher.start()
    const end = matcher.end()
    if (at === end || (wholeWord && !hasWordBoundaries(value, at, end))) continue
    const values = Array.from({ length: matcher.groupCount() + 1 }, (_, index) => {
      const start = matcher.start(index)
      const finish = matcher.end(index)
      return start < 0 ? undefined : field.text.slice(offsets?.[start] ?? start, offsets?.[finish] ?? finish)
    })
    const groups = names.length ? Object.fromEntries(names.map(([name, index]) => [name, values[index]])) : undefined
    positions.push({ at, term: value.slice(at, end), match: { values, groups } })
  }
  return positions
}

function positionsIn(value: string, needles: readonly string[], wholeWord: boolean): MatchPosition[] {
  const positions: MatchPosition[] = []
  for (const term of needles) {
    for (let at = findTerm(value, term, 0, wholeWord); at >= 0; at = findTerm(value, term, at + term.length, wholeWord)) {
      positions.push({ at, term })
    }
  }
  if (needles.length > 1) positions.sort((a, b) => a.at - b.at || b.term.length - a.term.length)
  return positions
}

function expandReplacement(replacement: string, match: Captures, input: string, at: number): string {
  const { values, groups } = match
  const whole = values[0] ?? ''
  // Use JavaScript's replacement tokens with the original captures, including unmatched groups.
  return replacement.replace(/\$(\$|&|\x60|'|<[^>]*>|\d{1,2})/g, (token, key: string) => {
    if (key === '$') return '$'
    if (key === '&') return whole
    if (key === '`') return input.slice(0, at)
    if (key === "'") return input.slice(at + whole.length)
    if (key.startsWith('<')) return groups ? groups[key.slice(1, -1)] ?? '' : token
    const number = Number(key)
    if (number > 0 && number < values.length) return values[number] ?? ''
    const first = Number(key[0])
    if (key.length === 2 && first > 0 && first < values.length) return (values[first] ?? '') + key[1]
    return token
  })
}
export class PreparedTalkSearch {
  readonly #editable = new WeakMap<TalkSearchHit, Editable>()
  readonly #last = new Map<boolean, { raw: string; title: string; matchCase: boolean; wholeWord: boolean; result: TalkSearchRun }>()

  readonly text: string
  readonly #slides: readonly IndexedSlide[]
  readonly #resolveIcon: IconKeyNormaliser

  constructor(text: string, slides: readonly IndexedSlide[], resolveIcon: IconKeyNormaliser) {
    this.text = text
    this.#slides = slides
    this.#resolveIcon = resolveIcon
  }

  search(raw: string, talkTitle = '', { matchCase = false, wholeWord = false, regex = false }: TalkSearchOptions = {}): TalkSearchRun {
    const previous = this.#last.get(regex)
    if (previous?.raw === raw && previous.title === talkTitle && previous.matchCase === matchCase && previous.wholeWord === wholeWord) {
      return previous.result
    }
    const query: SlideQuery = regex
      ? { scope: 'all', exact: false, text: raw, terms: [], types: [], from: [] }
      : parseQuery(raw, { matchCase })
    const active = regex ? raw.length > 0 : !isEmptyQuery(query)
    const hits: TalkSearchHit[] = []
    const order: number[] = []
    const result: TalkSearchRun = { query, active, hits, order }
    this.#last.set(regex, { raw, title: talkTitle, matchCase, wholeWord, result })
    let pattern: RE2JS | undefined
    if (regex && active) {
      try { pattern = RE2JS.compile(raw.normalize('NFC'), matchCase ? 0 : RE2JS.CASE_INSENSITIVE) }
      catch (error) {
        result.active = false
        result.error = error instanceof Error ? 'Invalid regular expression. ' + error.message : 'Invalid regular expression.'
        return result
      }
    }
    if (!active || (query.types.length && !query.types.includes('slide'))) return result
    const title = normalize(talkTitle, matchCase)
    if (!query.from.every(term => findTerm(title, normalize(term, matchCase), 0, wholeWord) !== -1)) return result

    const words = pattern ? [] : highlightTerms(query).map(term => normalize(term, matchCase)).filter(Boolean)
    const terms = [...new Set(words)]
      .sort((a, b) => b.length - a.length)
    // A multi-word, unquoted query still filters slides by all its words, as in the sidebar.
    // Replacement always applies to the literal phrase. Isolated word hits remain navigable.
    const phrase = words.length > 1 ? normalize(query.text.trim().replace(/^"|"$/g, ''), matchCase) : terms[0]
    const needles = phrase && !terms.includes(phrase) ? [phrase, ...terms] : terms

    const textOf = (field: IndexedField): MatchText => matchCase ? field.exact : field.folded
    for (const { slide, offset, fields } of this.#slides) {
      const scoped = query.scope === 'all' ? fields : fields.filter(field => inScope(field.kind, query.scope))
      if ((!scoped.length && query.scope !== 'all') || !terms.every(term => scoped.some(field => findTerm(textOf(field).value, term, 0, wholeWord) !== -1))) continue
      const firstHit = hits.length
      for (const field of scoped) {
        if (!pattern && !needles.length) break
        const { value, offsets } = pattern ? field.exact : textOf(field)
        const positions = pattern ? regexPositions(field, pattern, wholeWord) : positionsIn(value, needles, wholeWord)
        if (!positions.length) continue
        const fieldFrom = offset + field.range.from
        const fieldTo = offset + field.range.to
        const sourceMatch = field.text === this.text.slice(fieldFrom, fieldTo)
        const context = (field.rowBefore ?? '') + field.text + (field.rowAfter ?? '')
        const rowStart = field.rowBefore?.length ?? 0
        let previousEnd = -1
        for (const { at, term, match } of positions) {
          const from = offsets?.[at] ?? at
          const to = offsets?.[at + term.length] ?? at + term.length
          if (from < previousEnd || from === to) continue
          previousEnd = to
          const anchor = sourceMatch ? { from: fieldFrom + from, to: fieldFrom + to }
            : { from: fieldFrom, to: fieldTo }
          const protectedMatch = field.protectedRanges?.some(range =>
            offset + range.from < anchor.to && anchor.from < offset + range.to)
          const edit = field.editable && sourceMatch && !protectedMatch && (match || term === phrase) ? anchor : null
          const a = rowStart + from
          const b = rowStart + to
          const hit = {
            slide, kind: field.kind, row: field.row, picture: field.picture, anchor, edit,
            contextLine: { text: context, from: a, to: b },
            context: {
              before: (a > 36 ? '…' : '') + context.slice(Math.max(0, a - 36), a),
              match: context.slice(a, b),
              after: context.slice(b, b + 54) + (b + 54 < context.length ? '…' : '')
            }
          }
          if (edit) this.#editable.set(hit, { field, fieldFrom, range: { ...edit }, match })
          hits.push(hit)
        }
      }
      if (!pattern || hits.length > firstHit) order.push(slide.line)
    }
    return result
  }

  /** Results are tied to the buffer snapshot and to the field that issued them. */
  planReplace(hits: readonly TalkSearchHit[], replacement: string): { text: string; count: number } {
    const byField = new Map<number, { field: IndexedField; edits: ReplacementEdit[] }>()
    for (const hit of new Set(hits)) {
      const issuer = this.#editable.get(hit)
      if (!issuer) {
        if (hit.edit) throw new Error(STALE_TALK_SEARCH)
        continue
      }
      const value = issuer.match
        ? expandReplacement(replacement, issuer.match, issuer.field.text, issuer.range.from - issuer.fieldFrom)
        : replacement
      if (/[\r\n]/.test(value)) throw new Error('Enter a single line of replacement text.')
      if (/<!--|-->/.test(value)) throw new Error('Replace cannot insert a comment marker.')
      const edit = { ...issuer.range, value, field: issuer.field }
      const existing = byField.get(issuer.fieldFrom)
      if (existing) existing.edits.push(edit)
      else byField.set(issuer.fieldFrom, { field: issuer.field, edits: [edit] })
    }
    if (!byField.size) return { text: this.text, count: 0 }
    const edits: ReplacementEdit[] = []
    for (const [offset, { field, edits: fieldEdits }] of byField) {
      fieldEdits.sort((a, b) => a.from - b.from)
      const result = applyEdits(field.text, fieldEdits.map(edit => relativeEdit(edit, offset)))
      if (fieldEdits.some(edit => field.delimiter?.test(edit.value)) || (
        field.delimiter?.test(result) && !field.delimiter.test(field.text)
      ) || /<!--|-->/.test(result) && !/<!--|-->/.test(field.text)) {
        throw new Error('This replacement would change the Markdown structure (' + SEARCH_LOCATION[field.kind].toLowerCase() + ').')
      }
      edits.push(...fieldEdits)
    }
    edits.sort((a, b) => a.from - b.from)
    refuseChangedLineStructure(this.text, edits, this.#resolveIcon)
    return { text: applyEdits(this.text, edits), count: edits.length }
  }
}

function lineMarker(line: string): string {
  const trimmed = line.trimStart()
  if (TRIGGER_LINE_RE.test(trimmed.trimEnd())) return 'trigger line'
  return /^(#+|\x60{3,}|~{3,}|>+|\||:::(?:notes)?(?=\s|$)|(?:[-*+]|\d+[.)])(?=\s|$)|[-*=]{3,}$)/.exec(trimmed)?.[0] ?? ''
}

const INDENTED_CODE = /^(?: {4}| {0,3}\t)[ \t]*\S/
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])(?=\s|$)(.*)$/

function pollItemLabel(line: string, resolveIcon: IconKeyNormaliser): string | undefined {
  const item = LIST_ITEM.exec(blankHtmlComments(line).trimEnd())?.[1]
  if (item === undefined) return undefined
  const icon = listItemIconTokenSpanAt(item, resolveIcon)
  return (icon ? item.slice(0, icon.from) : item).trim()
}

function lineMarkup(line: string, field: SearchField, resolveIcon: IconKeyNormaliser): string {
  const visible = blankHtmlComments(line)
  const heading = /^\s*#{1,6}[ \t]+/.exec(visible)
  if (heading) {
    const title = visible.slice(heading[0].length)
    return JSON.stringify([parseHeadingAttrs(title).attrs, headingBraceGroups(title).map(group => [group.inner, group.authored])])
  }
  const list = LIST_ITEM.exec(visible.trimEnd())?.[1]
  if (field.kind === 'table') {
    const listTable = field.rowBefore === undefined
    const cells = listTable ? [list ?? visible] : splitTableRow(visible)
    return JSON.stringify(cells.map(cell => tableCellParts(cell, listTable ? resolveIcon : undefined).tokens.map(token => token.raw)))
  }
  const segments = list === undefined ? [visible] : field.contrast ? list.split('::') : [list]
  return JSON.stringify(segments.map(segment => [
    trailingSearchAttributes(segment).map(group => group.inner),
    (list === undefined ? paragraphIconTokenAt(segment) : listItemIconTokenSpanAt(segment, resolveIcon))?.key
  ]))
}

function refuseChangedLineStructure(text: string, edits: readonly ReplacementEdit[], resolveIcon: IconKeyNormaliser): void {
  // Check each fully edited line. Several safe-looking edits can together expose a marker,
  // and field boundaries omit the surrounding syntax (for example the edge of a table cell).
  for (let first = 0; first < edits.length;) {
    const from = text.lastIndexOf('\n', edits[first].from - 1) + 1
    const newline = text.indexOf('\n', edits[first].from)
    const to = newline === -1 ? text.length : newline
    let next = first + 1
    while (next < edits.length && edits[next].from < to) next++
    if (edits[next - 1].to > to) throw new Error('Replace matches one line at a time.')
    const before = text.slice(from, to)
    const lineEdits = edits.slice(first, next)
    const localEdits = lineEdits.map(edit => relativeEdit(edit, from))
    const after = applyEdits(before, localEdits)
    const { field } = lineEdits[0]
    if (field.contrast) {
      const beforeCount = before.split('::').length
      const afterCount = after.split('::').length
      const removed = afterCount < beforeCount || localEdits.some(({ from, to, value }) => {
        // Include neighbouring colons so a removal can’t be hidden by an addition elsewhere.
        const left = before.slice(Math.max(0, from - 1), from)
        const right = before.slice(to, to + 1)
        return (left + value + right).split('::').length < before.slice(Math.max(0, from - 1), to + 1).split('::').length
      })
      if (removed || afterCount > beforeCount) {
        throw new Error(`Replace would ${removed ? 'remove' : 'add'} a contrast separator (::).`)
      }
    }
    if (lineMarkup(before, field, resolveIcon) !== lineMarkup(after, field, resolveIcon)) {
      throw new Error('This replacement would change the Markdown structure of the line’s attributes or icon markup.')
    }
    if (field.poll && pollItemLabel(after, resolveIcon) === '' && pollItemLabel(before, resolveIcon)) {
      throw new Error('Replace would leave a poll list item empty.')
    }
    if (INDENTED_CODE.test(after) && !INDENTED_CODE.test(before)) {
      throw new Error('Replace would start an indented code block.')
    }
    if (lineMarker(before) !== lineMarker(after)) {
      throw new Error('This replacement would change the Markdown structure at the start of a line.')
    }
    first = next
  }
}

function relativeEdit({ from, to, value }: ReplacementEdit, offset: number): Range & { value: string } {
  return { from: from - offset, to: to - offset, value }
}

function applyEdits(text: string, edits: readonly (Range & { value: string })[]): string {
  const parts: string[] = []
  let cursor = 0
  for (const { from, to, value } of edits) {
    if (from < cursor) throw new Error('The selected matches overlap. Search again before replacing.')
    parts.push(text.slice(cursor, from), value)
    cursor = to
  }
  return parts.join('') + text.slice(cursor)
}

/** One live revision, reusing parsed fields of unchanged and moved slides. No compiler or I/O. */
export function createTalkSearchIndex() {
  let revision: { text: string; resolveIcon: IconKeyNormaliser; slides: readonly IndexedSlide[] } | undefined
  let cached = new Map<string, readonly IndexedField[]>()
  let last: { pictures: ReadonlyFields; titles: WidgetTitles; search: PreparedTalkSearch } | undefined
  return {
    read(text: string, pictures = NO_PICTURES, titles = NO_TITLES, resolveIcon = possibleSearchIcon): PreparedTalkSearch {
      if (revision?.text !== text || revision.resolveIcon !== resolveIcon) {
        if (revision?.resolveIcon !== resolveIcon) cached = new Map()
        const regions = readOutlineObjectRegions(text)
        const headings = regions.headingLevels.flatMap((level, i) => level >= 2 ? [i] : [])
        const nextCache = new Map<string, readonly IndexedField[]>()
        const slides = headings.map((line, i) => {
          const offset = regions.lineStarts[line]
          const next = regions.lineStarts[headings[i + 1]] ?? text.length
          const block = text.slice(offset, next).trimEnd()
          const fields = nextCache.get(block) ?? cached.get(block) ?? slideSearchFields(block, resolveIcon).map(prepare)
          nextCache.set(block, fields)
          const title = fields.filter(field => field.kind === 'title').map(field => field.text).join('').trim()
          return { offset, slide: { line: line + 1, title: title || 'Untitled slide' }, fields }
        })
        cached = nextCache
        revision = { text, resolveIcon, slides }
        last = undefined
      }
      if (last?.pictures === pictures && last.titles === titles) return last.search
      const slides = revision.slides.map(indexed => {
        const title = titles.get(indexed.slide.line)
        const fields = indexed.fields.map(field => {
          if (field.kind !== 'picture-ocr' || !field.picture) return field
          const text = pictures.get(field.picture)
          return text ? prepare({ ...field, text }) : field
        })
        if (title && !fields.some(field => field.kind === 'embed' && field.text === title)) {
          const anchor = fields.find(field => field.kind === 'embed')?.range ?? { from: 0, to: 0 }
          fields.push(prepare({ kind: 'embed', text: title, range: anchor, editable: false }))
        }
        return { ...indexed, fields }
      })
      const search = new PreparedTalkSearch(text, slides, resolveIcon)
      last = { pictures, titles, search }
      return search
    }
  }
}

export const emptyTalkSearch = createTalkSearchIndex().read('')
