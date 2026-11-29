import { SEARCH_LOCATION, type TalkSearchRun } from './inTalkSearch.ts'
// The grid's and the outline's search over one query (ticket 2): which slides match, where the hits are, the line
// under each hit and Previous/Next. Pure; the match, highlight and snippet are src/shared/slide-handling/query.ts.
import {
  highlightTerms, type Snippet as SharedSnippet, type SlideQuery
} from '../../../shared/slide-handling/query.ts'

export type Snippet = Omit<SharedSnippet, 'label'> & { label: string }

export interface SearchRun {
  query: SlideQuery
  /** A query with something to look for; false = show everything as usual. */
  active: boolean
  /** Strings to mark in shown text. */
  terms: string[]
  /** Hit keys in talk order. */
  order: number[]
  isHit: ReadonlySet<number>
  snippets: ReadonlyMap<number, Snippet>
}

/** The quick surfaces project the same occurrence results onto their slide rows or card indexes. */
export function previewSearch(run: TalkSearchRun, order: readonly number[], keyForLine: (line: number) => number | undefined): SearchRun {
  const hitKeys = new Set(run.order.flatMap(line => {
    const key = keyForLine(line)
    return key == null ? [] : [key]
  }))
  const hits = order.filter(key => hitKeys.has(key))
  const snippets = new Map<number, Snippet>()
  for (const hit of run.hits) {
    if (hit.kind === 'title') continue
    const key = keyForLine(hit.slide.line)
    if (key == null || snippets.has(key)) continue
    const { before, match, after } = hit.context
    snippets.set(key, {
      label: hit.kind.startsWith('picture-') ? 'in picture' : hit.kind === 'body' ? 'in text' : SEARCH_LOCATION[hit.kind].toLowerCase(),
      segments: [{ text: before, hit: false }, { text: match, hit: true }, { text: after, hit: false }]
    })
  }
  return { query: run.query, active: run.active, terms: highlightTerms(run.query), order: hits, isHit: hitKeys, snippets }
}

/** Previous / Next through the hits in talk order, wrapping; from nothing, Next is the first and Previous the last. */
export function stepHit(order: readonly number[], current: number | null, dir: 1 | -1): number | null {
  if (order.length === 0) return null
  const at = current == null ? -1 : order.indexOf(current)
  if (at < 0) return order[dir > 0 ? 0 : order.length - 1]
  return order[(at + dir + order.length) % order.length]
}

/** "k of N": k is 1-based, 0 when the current slide is not a hit. */
export function hitPosition(order: readonly number[], current: number | null): { k: number; n: number } {
  const at = current == null ? -1 : order.indexOf(current)
  return { k: at + 1, n: order.length }
}

/** The first hit at or after `from` (talk order), else the first hit: where a typed query lands. */
export function firstHitFrom(order: readonly number[], from: number | null): number | null {
  if (order.length === 0) return null
  if (from == null) return order[0]
  return order.find((k) => k >= from) ?? order[0]
}

/** Hits inside each section row (its descendants, not itself), by line. */
export function sectionHitCounts(rows: ReadonlyArray<{ line: number; level: number }>, isHit: ReadonlySet<number>): Map<number, number> {
  const out = new Map<number, number>()
  rows.forEach((r, i) => {
    let n = 0
    for (let j = i + 1; j < rows.length && rows[j].level > r.level; j++) if (isHit.has(rows[j].line)) n++
    if (i + 1 < rows.length && rows[i + 1].level > r.level) out.set(r.line, n)
  })
  return out
}
