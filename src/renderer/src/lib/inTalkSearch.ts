import { readOutlineObjectRegions } from '../../../shared/objects/outline-object-regions.ts'
import { highlightTerms, isEmptyQuery, parseQuery, type SlideQuery } from '../../../shared/slide-handling/query.ts'
import { TRIGGER_LINE_RE } from '../../../shared/trigger-line.ts'
import { slideSearchFields, type Range, type SearchField, type SearchKind } from './inTalkSearchFields.ts'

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
export type TalkSearchOptions = { matchCase?: boolean; wholeWord?: boolean }
type IndexedSlide = { slide: SearchSlide; offset: number; fields: readonly IndexedField[] }
type ReadonlyFields = ReadonlyMap<string, string>
type WidgetTitles = ReadonlyMap<number, string>
const NO_PICTURES: ReadonlyFields = new Map()
const NO_TITLES: WidgetTitles = new Map()
const normalize = (text: string, matchCase: boolean): string => {
  const nfc = text.normalize('NFC')
  return matchCase ? nfc : nfc.toLowerCase()
}

function matchText(text: string, normalized: string, matchCase: boolean): MatchText {
  if (normalized.length === text.length && text === text.normalize('NFC')) return { value: normalized }

  // NFC can collapse a typed accent and lowercasing can expand a character. Preserve editor offsets.
  const offsets: number[] = []
  let shaped = ''
  for (const cluster of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const next = normalize(cluster[0], matchCase)
    for (let k = 0; k < next.length; k++) offsets.push(cluster.index)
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

function findTerm(text: string, term: string, start: number, wholeWord: boolean): number {
  let at = text.indexOf(term, start)
  if (!wholeWord) return at
  while (at >= 0) {
    if (!WORD_END.test(text.slice(0, at)) && !WORD_START.test(text.slice(at + term.length))) return at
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
  hits: readonly TalkSearchHit[]
  /** Heading lines in source order. Also handles type/talk filters with no text term. */
  order: readonly number[]
}

type Editable = { field: IndexedField; fieldFrom: number; range: Range }
export class PreparedTalkSearch {
  readonly #editable = new WeakMap<TalkSearchHit, Editable>()
  #last: { raw: string; title: string; matchCase: boolean; wholeWord: boolean; result: TalkSearchRun } | undefined

  readonly text: string
  readonly #slides: readonly IndexedSlide[]

  constructor(text: string, slides: readonly IndexedSlide[]) {
    this.text = text
    this.#slides = slides
  }

  search(raw: string, talkTitle = '', { matchCase = false, wholeWord = false }: TalkSearchOptions = {}): TalkSearchRun {
    const previous = this.#last
    if (previous?.raw === raw && previous.title === talkTitle && previous.matchCase === matchCase && previous.wholeWord === wholeWord) {
      return previous.result
    }
    const query = parseQuery(raw, { matchCase })
    const active = !isEmptyQuery(query)
    const hits: TalkSearchHit[] = []
    const order: number[] = []
    const result = { query, active, hits, order }
    this.#last = { raw, title: talkTitle, matchCase, wholeWord, result }
    if (!active || (query.types.length && !query.types.includes('slide'))) return result
    const title = normalize(talkTitle, matchCase)
    if (!query.from.every(term => findTerm(title, normalize(term, matchCase), 0, wholeWord) !== -1)) return result

    const words = highlightTerms(query).map(term => normalize(term, matchCase)).filter(Boolean)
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
      order.push(slide.line)
      if (!needles.length) continue
      for (const field of scoped) {
        const { value, offsets } = textOf(field)
        const positions: { at: number; term: string }[] = []
        for (const term of needles) {
          for (let at = findTerm(value, term, 0, wholeWord); at >= 0; at = findTerm(value, term, at + term.length, wholeWord)) {
            positions.push({ at, term })
          }
        }
        if (!positions.length) continue
        if (needles.length > 1) positions.sort((a, b) => a.at - b.at || b.term.length - a.term.length)
        const fieldFrom = offset + field.range.from
        const fieldTo = offset + field.range.to
        const sourceMatch = field.text === this.text.slice(fieldFrom, fieldTo)
        const context = (field.rowBefore ?? '') + field.text + (field.rowAfter ?? '')
        const rowStart = field.rowBefore?.length ?? 0
        let previousEnd = -1
        for (const { at, term } of positions) {
          const from = offsets?.[at] ?? at
          const to = offsets?.[at + term.length] ?? at + term.length
          if (from < previousEnd || from === to) continue
          previousEnd = to
          const anchor = sourceMatch ? { from: fieldFrom + from, to: fieldFrom + to }
            : { from: fieldFrom, to: fieldTo }
          const edit = field.editable && sourceMatch && term === phrase ? anchor : null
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
          if (edit) this.#editable.set(hit, { field, fieldFrom, range: { ...edit } })
          hits.push(hit)
        }
      }
    }
    return result
  }

  /** Results are tied to the buffer snapshot and to the field that issued them. */
  planReplace(hits: readonly TalkSearchHit[], replacement: string): { text: string; count: number } {
    const byField = new Map<number, { field: IndexedField; edits: Range[] }>()
    for (const hit of new Set(hits)) {
      const issuer = this.#editable.get(hit)
      if (!issuer) {
        if (hit.edit) throw new Error(STALE_TALK_SEARCH)
        continue
      }
      const existing = byField.get(issuer.fieldFrom)
      if (existing) existing.edits.push(issuer.range)
      else byField.set(issuer.fieldFrom, { field: issuer.field, edits: [issuer.range] })
    }
    if (!byField.size) return { text: this.text, count: 0 }
    if (/[\r\n]/.test(replacement)) throw new Error('Enter a single line of replacement text.')
    if (/<!--|-->/.test(replacement)) throw new Error('Replace cannot insert a comment marker.')
    const edits: Range[] = []
    for (const [offset, { field, edits: fieldEdits }] of byField) {
      fieldEdits.sort((a, b) => a.from - b.from)
      const result = applyEdits(field.text, fieldEdits.map(edit => ({ from: edit.from - offset, to: edit.to - offset })), replacement)
      if (field.delimiter?.test(replacement) || (
        field.delimiter?.test(result) && !field.delimiter.test(field.text)
      ) || /<!--|-->/.test(result) && !/<!--|-->/.test(field.text)) {
        throw new Error('This replacement would change the Markdown structure (' + SEARCH_LOCATION[field.kind].toLowerCase() + ').')
      }
      edits.push(...fieldEdits)
    }
    edits.sort((a, b) => a.from - b.from)
    refuseChangedLineStructure(this.text, edits, replacement)
    return { text: applyEdits(this.text, edits, replacement), count: edits.length }
  }
}

function lineMarker(line: string): string {
  const trimmed = line.trimStart()
  if (TRIGGER_LINE_RE.test(trimmed.trimEnd())) return 'trigger line'
  return /^(#+|\x60{3,}|~{3,}|>+|\||:::(?:notes)?(?=\s|$)|(?:[-*+]|\d+[.)])(?=\s|$)|[-*=]{3,}$)/.exec(trimmed)?.[0] ?? ''
}

function refuseChangedLineStructure(text: string, edits: readonly Range[], replacement: string): void {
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
    const after = applyEdits(before, edits.slice(first, next).map(edit => ({ from: edit.from - from, to: edit.to - from })), replacement)
    if (lineMarker(before) !== lineMarker(after)) {
      throw new Error('This replacement would change the Markdown structure at the start of a line.')
    }
    first = next
  }
}

function applyEdits(text: string, edits: readonly Range[], replacement: string): string {
  const parts: string[] = []
  let cursor = 0
  for (const { from, to } of edits) {
    if (from < cursor) throw new Error('The selected matches overlap. Search again before replacing.')
    parts.push(text.slice(cursor, from), replacement)
    cursor = to
  }
  return parts.join('') + text.slice(cursor)
}

/** One live revision, reusing parsed fields of unchanged and moved slides. No compiler or I/O. */
export function createTalkSearchIndex() {
  let revision: { text: string; slides: readonly IndexedSlide[] } | undefined
  let cached = new Map<string, readonly IndexedField[]>()
  let last: { pictures: ReadonlyFields; titles: WidgetTitles; search: PreparedTalkSearch } | undefined
  return {
    read(text: string, pictures = NO_PICTURES, titles = NO_TITLES): PreparedTalkSearch {
      if (revision?.text !== text) {
        const regions = readOutlineObjectRegions(text)
        const headings = regions.headingLevels.flatMap((level, i) => level >= 2 ? [i] : [])
        const nextCache = new Map<string, readonly IndexedField[]>()
        const slides = headings.map((line, i) => {
          const offset = regions.lineStarts[line]
          const next = regions.lineStarts[headings[i + 1]] ?? text.length
          const block = text.slice(offset, next).trimEnd()
          const fields = nextCache.get(block) ?? cached.get(block) ?? slideSearchFields(block).map(prepare)
          nextCache.set(block, fields)
          const title = fields.filter(field => field.kind === 'title').map(field => field.text).join('').trim()
          return { offset, slide: { line: line + 1, title: title || 'Untitled slide' }, fields }
        })
        cached = nextCache
        revision = { text, slides }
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
      const search = new PreparedTalkSearch(text, slides)
      last = { pictures, titles, search }
      return search
    }
  }
}

export const emptyTalkSearch = createTalkSearchIndex().read('')
