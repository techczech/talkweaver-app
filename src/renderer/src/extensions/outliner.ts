// Context-aware outliner operations for the CodeMirror editor (ADR-0005 one-tree model:
// heading depth = structural spine; list indentation = nesting; paragraphs are leaf nodes).
//
// Keyboard contract (wired in Editor.tsx, ⌘ = Mod on macOS):
//   ⌘⇧↑ / ⌘⇧↓            move the current NODE among its siblings:
//                          - heading  → the whole section (heading + everything under it)
//                          - list item→ the item + all its sub-items
//                          - paragraph→ the selected line(s)
//   ⌘⇧← / ⌘⇧→            promote / demote ONLY the current line's level
//   ⌘⌥⇧← / ⌘⌥⇧→          promote / demote the current line AND its subtree below it
//
// All ops rewrite the whole doc in one transaction and restore the caret to the same
// logical line/column, so onContentChange + autosave stay in sync (ADR-0001 canonical).
import { EditorView } from '@codemirror/view'
import { isolateHistory } from '@codemirror/commands'
import { headingOrderFromLineOrder } from '../../../shared/outline-save-identity'
import { preserveHeadingOwners } from './outlineSaveIdentity'
import { EditorSelection, Facet, StateEffect, type EditorState, type Transaction } from '@codemirror/state'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
import { inlineMarkRanges } from './inlineMark'
import {
  collapseDuplicateKeys,
  collapseDuplicateLayouts,
  fencedLineFlags,
  normalizePositions
} from '../../../shared/outline-normalize'
import {
  caretLineAfterTriggerBlock,
  logicalTriggerBlockAfterHeading,
  PROTECTED_HEADING_RE,
  TRIGGER_LINE_RE
} from '../../../shared/trigger-line'
import { chartObjectTokenAt } from '../../../../compiler/scripts/lib/03-object-token.mjs'
import { notify } from '../lib/notify'
import { minimalChange } from '../lib/minimalChange'
import { hasOpenObjectBlock, objectBlocksIn } from './objectBlocks/field'
import { typedByKey } from './keyTypedMark'
import { currentFocusRange, slideTextTitleAt } from './focusScope'
import { plainFactsOf } from './plainView/outlineLines'
import { insertAtHeadingEnd } from './headingEndInsert'
import { relocateBlock, relocateBlockInto, relocateBlockToEnd } from './slideOutline'
import { reLevelHeadingLines } from '../../../shared/heading-relevel'
import { headingLevels, headingLevelsOfText, headingMarkLevel } from '../../../shared/heading-lines'
import { LayoutVerbError, setQuoteForm, type QuoteFormChoice } from '../../../shared/layout-verbs'

const INDENT = '  ' // one list level = two spaces

// The mark these key commands put on a change made for a key press that types: `typedByKey` (keyTypedMark.ts).
export { isKeyTyped } from './keyTypedMark'

// The level a line's heading marker gives it. Whether the line IS a heading also depends on the
// lines above it (a `# comment` in a code fence is not one): the functions below ask the fence mask
// (levelAt) or the whole heading map (headingLevels, src/shared/heading-lines.ts), once per call.
export function headingLevel(s: string): number {
  return headingMarkLevel(s)
}
export function leadingWidth(s: string): number {
  const m = s.match(/^[ \t]*/)
  return m ? m[0].replace(/\t/g, INDENT).length : 0
}
export function listMatch(s: string): { indent: number } | null {
  const m = s.match(/^([ \t]*)([-*+]|\d+[.)])\s+/)
  return m ? { indent: m[1].replace(/\t/g, INDENT).length } : null
}
export function isBlank(s: string): boolean {
  return /^\s*$/.test(s)
}

// headingLevel gated by the fence mask: a fenced/comment-hidden line is structurally level 0.
function levelAt(lines: string[], i: number, fenced?: boolean[]): number {
  if (fenced && fenced[i]) return 0
  return headingLevel(lines[i])
}

// Place a single bare layout trigger (e.g. `{cards}`) on the current slide's Trigger line — the
// line immediately after the heading — REPLACING an existing Trigger line instead of stacking a
// second `{...}` line lower down (which the compiler treats as literal content, not a trigger).
// `slashLineNum` is the 1-based line where the user typed "/". Returns true when it handled the
// placement (caller must not also insert); false to fall back to a plain replace. Multi-line
// templates (⌘-Enter) fall back — they scaffold a fresh slide rather than re-set one layout.
export function placeLayoutTrigger(view: EditorView, slashLineNum: number, trigger: string): boolean {
  if (trigger.includes('\n')) return false
  const doc = view.state.doc
  if (slashLineNum < 1 || slashLineNum > doc.lines) return false
  // Nearest heading at or above the slash line (any level). None → not on a slide; fall back.
  const levels = headingLevels(doc.toString().split('\n'))
  let headingNum = -1
  for (let n = slashLineNum; n >= 1; n -= 1) {
    if (levels[n - 1] >= 1) { headingNum = n; break }
  }
  if (headingNum < 0) return false
  const slashLine = doc.line(slashLineNum)
  // Existing Trigger line: the line right after the heading, if trigger-only and not the slash line.
  let existing: { from: number; to: number } | null = null
  if (headingNum + 1 <= doc.lines) {
    const after = doc.line(headingNum + 1)
    if (after.number !== slashLineNum && TRIGGER_LINE_RE.test(after.text)) {
      existing = { from: after.from, to: after.to }
    }
  }
  const changes: { from: number; to: number; insert: string }[] = []
  // Drop the slash line (with its trailing newline when it is not the last line).
  changes.push({
    from: slashLine.from,
    to: Math.min(doc.length, slashLine.to + (slashLineNum < doc.lines ? 1 : 0)),
    insert: ''
  })
  if (existing) {
    changes.push({ from: existing.from, to: existing.to, insert: trigger })
  } else {
    const h = doc.line(headingNum)
    changes.push({ from: h.to, to: h.to, insert: '\n' + trigger })
  }
  changes.sort((a, b) => a.from - b.from)
  view.dispatch({ changes })
  view.focus()
  return true
}

// Place a bare layout trigger on the CURRENT slide's Trigger line, addressed by the caret position
// (no slash line to remove). Used by ⌘L — the keyboard replacement for the `/` picker. Finds the
// nearest heading at/above the caret, then sets/replaces that slide's Trigger line. Returns true on
// success; false when the caret is not under a heading (no slide to target). Multi-line templates
// (⌘-Enter) are handled elsewhere and pass through false.
export function placeLayoutTriggerAtCursor(view: EditorView, trigger: string): boolean {
  if (trigger.includes('\n')) return false
  const doc = view.state.doc
  const caretLineNum = doc.lineAt(view.state.selection.main.head).number
  const levels = headingLevels(doc.toString().split('\n'))
  let headingNum = -1
  for (let n = caretLineNum; n >= 1; n -= 1) {
    if (levels[n - 1] >= 1) { headingNum = n; break }
  }
  if (headingNum < 0) return false
  // Existing Trigger line: the line right after the heading, if it is trigger-only.
  let existing: { from: number; to: number } | null = null
  if (headingNum + 1 <= doc.lines) {
    const after = doc.line(headingNum + 1)
    if (TRIGGER_LINE_RE.test(after.text)) existing = { from: after.from, to: after.to }
  }
  if (existing) {
    view.dispatch({ changes: { from: existing.from, to: existing.to, insert: trigger } })
  } else {
    const h = doc.line(headingNum)
    view.dispatch({ changes: { from: h.to, to: h.to, insert: '\n' + trigger } })
  }
  view.focus()
  return true
}

// 0-based index of the closing `---` of YAML frontmatter, or -1 if there is none. The body
// (editable outline) starts on the next line. The frontmatter is PROTECTED from outliner
// operations so a stray ⌘⇧-arrow can't reorder or re-level the deck's metadata.
export function frontmatterEnd(lines: string[]): number {
  if ((lines[0] ?? '').trim() !== '---') return -1
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') return i
  }
  return -1
}
function bodyStart(lines: string[]): number {
  const fe = frontmatterEnd(lines)
  return fe >= 0 ? fe + 1 : 0
}
function cursorInFrontmatter(view: EditorView): boolean {
  const lines = view.state.doc.toString().split('\n')
  const i = view.state.doc.lineAt(view.state.selection.main.head).number - 1
  return i <= frontmatterEnd(lines) // the --- lines and everything between them
}

// A slide's HEAD: its heading line and the lines directly under it that belong to it (its `{id=…}`
// and layout lines), as the app's one reader of that block reads them
// (logicalTriggerBlockAfterHeading, src/shared/trigger-line.ts: blank lines before the block are
// part of it, a chart token that owns the list under it ends it). The same block headingEndInsert.ts
// keeps under its heading for a paste and for Enter. Answers the head that holds line `i` as
// [start, end) with `start` the heading line, or null when line `i` is a body line (or front matter).
// The moves below never put a line inside a head and never move part of one (issue 121).
function headAt(lines: string[], i: number, bs: number, fenced: boolean[]): { start: number; end: number } | null {
  const near = headAbove(lines, i, bs, fenced)
  return near && i < near.end ? near : null
}
// The head of the nearest heading at or above line `i` in the body, whether or not it holds line `i`
// (null: no heading there). One scan back to that heading. A caller that asks about a run of lines
// with no heading among them asks once and compares each line with `end` (headAt for each line would
// scan back again for each: a long run then costs its length squared).
function headAbove(lines: string[], i: number, bs: number, fenced: boolean[]): { start: number; end: number } | null {
  let h = i
  while (h >= bs && levelAt(lines, h, fenced) === 0) h -= 1
  if (h < bs) return null
  return { start: h, end: logicalTriggerBlockAfterHeading(lines, h)?.end ?? h + 1 }
}

type NodeKind = 'heading' | 'list' | 'para'
interface NodeBlock {
  start: number
  end: number // exclusive
  kind: NodeKind
  level: number // heading #-count, or list indent width, or 0 for paragraph
}

// The block of the node rooted at line `i`: a heading section, a list item + its sub-items,
// or a single paragraph line. Deeper-indented lines belong to a list item; blank lines and
// shallower/sibling lines end it. `fenced` (when supplied) hides fenced/comment lines from every
// boundary decision, so a `# fake` inside a fence never terminates a heading block.
function nodeBlock(lines: string[], i: number, fenced?: boolean[]): NodeBlock {
  const hl = levelAt(lines, i, fenced)
  if (hl > 0) {
    let end = i + 1
    while (end < lines.length) {
      const h = levelAt(lines, end, fenced)
      if (h > 0 && h <= hl) break
      end++
    }
    return { start: i, end, kind: 'heading', level: hl }
  }
  const lm = listMatch(lines[i])
  if (lm) {
    let end = i + 1
    while (end < lines.length) {
      if (levelAt(lines, end, fenced) > 0) break
      if (isBlank(lines[end])) break
      const elm = listMatch(lines[end])
      const indent = elm ? elm.indent : leadingWidth(lines[end])
      if (indent <= lm.indent) break // sibling or shallower
      end++
    }
    return { start: i, end, kind: 'list', level: lm.indent }
  }
  return { start: i, end: i + 1, kind: 'para', level: 0 }
}

// Find the sibling node block immediately before/after the block rooted at `i`, at the same
// structural level, without crossing a parent boundary. Returns null when there is no sibling
// in that direction (e.g. first child of a section).
function siblingBlock(
  lines: string[],
  block: NodeBlock,
  dir: 'up' | 'down',
  fenced?: boolean[]
): NodeBlock | null {
  if (block.kind === 'heading') {
    if (dir === 'down') {
      const j = block.end
      if (j >= lines.length) return null
      const h = levelAt(lines, j, fenced)
      if (h !== block.level) return null // shallower heading = parent boundary / end
      return nodeBlock(lines, j, fenced)
    }
    // up: nearest heading strictly before block.start
    let k = block.start - 1
    while (k >= 0 && levelAt(lines, k, fenced) === 0) k--
    if (k < 0) return null
    const h = levelAt(lines, k, fenced)
    if (h < block.level) return null // hit an ancestor → no previous sibling
    if (h > block.level) {
      // deeper heading belongs to a previous sibling section; root it
      let r = k
      while (r > 0 && !(levelAt(lines, r, fenced) > 0 && levelAt(lines, r, fenced) <= block.level)) r--
      if (levelAt(lines, r, fenced) !== block.level) return null
      return nodeBlock(lines, r, fenced)
    }
    return nodeBlock(lines, k, fenced)
  }
  if (block.kind === 'list') {
    if (dir === 'down') {
      const j = block.end
      if (j >= lines.length) return null
      if (levelAt(lines, j, fenced) > 0 || isBlank(lines[j])) return null
      const lm = listMatch(lines[j])
      const indent = lm ? lm.indent : leadingWidth(lines[j])
      if (!lm || indent !== block.level) return null
      return nodeBlock(lines, j, fenced)
    }
    let k = block.start - 1
    if (k < 0 || isBlank(lines[k]) || levelAt(lines, k, fenced) > 0) return null
    const lm = listMatch(lines[k])
    const indent = lm ? lm.indent : leadingWidth(lines[k])
    if (indent < block.level) return null // parent item
    // walk to the root of the previous sibling at the same indent
    let r = k
    while (r > 0) {
      const rlm = listMatch(lines[r])
      const rIndent = rlm ? rlm.indent : leadingWidth(lines[r])
      if (rlm && rIndent === block.level) break
      if (levelAt(lines, r, fenced) > 0 || isBlank(lines[r])) return null
      if (rIndent < block.level) return null
      r--
    }
    const rlm = listMatch(lines[r])
    if (!rlm || rlm.indent !== block.level) return null
    return nodeBlock(lines, r, fenced)
  }
  // paragraph: sibling is the adjacent single line (skip nothing — direct swap)
  if (dir === 'down') {
    const j = block.end
    if (j >= lines.length) return null
    return { start: j, end: j + 1, kind: 'para', level: 0 }
  }
  const k = block.start - 1
  if (k < 0) return null
  return { start: k, end: k + 1, kind: 'para', level: 0 }
}

// Uniform heading-level shift of a block of lines (spec Q5 re-levelling). Every heading line in
// `block` moves by `delta`; non-heading and fenced/comment-hidden lines are untouched (`fenced`
// is the mask slice aligned with `block`). Invariant: cross-container moves only SHALLOW the tree
// (the destination parent is always shallower than the block root, so delta ≤ 0 and the shifted
// levels stay within 2–6) — the 1–6 clamp is unreachable in practice and kept purely as defence.
// The shared helper (shared/heading-relevel.ts), also used by the section insert.
const reLevelLines = reLevelHeadingLines

// Cross-container heading move (spec §5, decision Q5). When a heading block has NO same-level
// sibling in `dir` and the blocker is a heading boundary, the whole block (subtree included)
// relocates INTO the adjacent container — as its FIRST child moving down, LAST child moving up —
// and every heading in the block re-levels uniformly by `newParentLevel + 1 − block.level`
// (always ≤ 0: the destination parent is shallower than the block root, so cross-moves only
// shallow the tree — see reLevelLines). Returns the rewritten lines + the new 0-based index of
// the moved heading, or
// null when there is no adjacent container to cross into (document edge / above the first section).
// Pure (lines in, lines out) so scripts/test-outliner-moves.mjs can exercise it directly.
export function moveHeadingBlock(
  lines: string[],
  i: number,
  dir: 'up' | 'down',
  bs: number
): { lines: string[]; caret: number; removed: [number, number]; insertAt: number } | null {
  // Fence/comment mask, computed once per invocation: fenced lines are never block boundaries,
  // receivers, or re-level targets (reviewer scenarios (c)/(d) — live fence corruption otherwise).
  const fenced = fencedLineFlags(lines)
  const block = nodeBlock(lines, i, fenced)
  if (block.kind !== 'heading') return null
  if (block.start < bs) return null

  if (dir === 'down') {
    const j = block.end
    if (j >= lines.length) return null // document edge — no container below
    const boundaryLevel = levelAt(lines, j, fenced)
    // nodeBlock guarantees lines[j] (when present) is a heading ≤ block.level; a same-level one is
    // a sibling handled by siblingBlock, so here it must be strictly shallower (a real boundary).
    if (boundaryLevel === 0 || boundaryLevel >= block.level) return null
    const moved = reLevelLines(
      lines.slice(block.start, block.end),
      boundaryLevel + 1 - block.level,
      fenced.slice(block.start, block.end)
    )
    const rest = [...lines.slice(0, block.start), ...lines.slice(block.end)]
    // The boundary heading, once the block is spliced out, sits at index block.start in `rest`.
    // Right after the boundary heading's head = its first child. The head is the heading and every
    // id and layout line under it (headAt): the moved block is never wedged between them.
    const insertAt = logicalTriggerBlockAfterHeading(rest, block.start)?.end ?? block.start + 1
    const out = [...rest.slice(0, insertAt), ...moved, ...rest.slice(insertAt)]
    return { lines: out, caret: insertAt + (i - block.start), removed: [block.start, block.end], insertAt }
  }

  // up: the block is the first child of its parent — leave the parent and become the LAST child of
  // the adjacent container above (the parent's previous sibling, or the grandparent if none).
  let p = block.start - 1
  while (p >= bs && levelAt(lines, p, fenced) === 0) p -= 1
  if (p < bs) return null // nothing above in the body
  const parentLevel = levelAt(lines, p, fenced)
  if (parentLevel === 0 || parentLevel >= block.level) return null // sibling/deeper — not our case
  // Receiver: nearest heading above the parent at ≤ parent's level. Everything between it and the
  // parent is its subtree, so inserting before the parent appends the block as its last child.
  let r = p - 1
  while (r >= bs && !(levelAt(lines, r, fenced) > 0 && levelAt(lines, r, fenced) <= parentLevel)) r -= 1
  if (r < bs) return null // parent is the first section — no container above to receive it
  const newParentLevel = levelAt(lines, r, fenced)
  const moved = reLevelLines(
    lines.slice(block.start, block.end),
    newParentLevel + 1 - block.level,
    fenced.slice(block.start, block.end)
  )
  const out = [
    ...lines.slice(0, p),
    ...moved,
    ...lines.slice(p, block.start),
    ...lines.slice(block.end)
  ]
  return { lines: out, caret: p + (i - block.start), removed: [block.start, block.end], insertAt: p }
}

function offsetOfLine(lines: string[], lineIdx: number, col: number): number {
  let off = 0
  for (let k = 0; k < lineIdx; k++) off += lines[k].length + 1
  return off + Math.min(col, lines[lineIdx]?.length ?? 0)
}

// Minimal change between two doc strings: the differing middle span only (common prefix/suffix
// trimmed). A full `from:0,to:end` replace makes CodeMirror treat the whole doc as new and DROP its
// scroll anchor (the viewport snaps to the top); a minimal change keeps the anchor, so an in-place
// edit stays exactly where it is. Outliner ops rebuild the whole `lines` array, so we diff here.
// One implementation, shared with the workspace's buffer-first mutations (lib/minimalChange.ts).
export { minimalChange }

// `typed`: the change is the direct result of a key press that types (see `keyTyped`).
function applyDoc(view: EditorView, lines: string[], caretLine: number, caretCol: number, typed = false, sourceLines?: readonly number[]): boolean {
  const newText = lines.join('\n')
  const pos = offsetOfLine(lines, Math.max(0, Math.min(caretLine, lines.length - 1)), caretCol)
  const before = view.state.doc.toString()
  const ch = minimalChange(before, newText)
  view.dispatch({
    changes: { from: ch.from, to: ch.to, insert: ch.insert },
    selection: EditorSelection.cursor(pos),
    effects: sourceLines && preserveHeadingOwners.of(headingOrderFromLineOrder(before, newText, sourceLines)),
    scrollIntoView: true,
    ...(typed ? typedByKey() : {})
  })
  return true
}

// A move's dispatch. In Slide Focus the move is declined (nothing changes, like a move with nowhere
// to go) when a line outside the focused band would change, or the band's first line (the focused
// slide's heading) or a line put above it: the band is set when the slide is focused and is not
// read again from the text, so a slide or a line moved across its edge left it on the wrong lines.
function applyMove(view: EditorView, lines: string[], newLines: string[], caretLine: number, caretCol: number, sourceLines: readonly number[]): boolean {
  const focus = currentFocusRange(view.state)
  if (focus && newLines.length === lines.length) {
    let lo = 0
    while (lo < lines.length && lines[lo] === newLines[lo]) lo += 1
    let hi = lines.length - 1
    while (hi > lo && lines[hi] === newLines[hi]) hi -= 1
    if (lo < lines.length) {
      const doc = view.state.doc
      const first = doc.lineAt(focus.from).number - 1
      const last = (focus.to > focus.from ? doc.lineAt(focus.to - 1) : doc.lineAt(focus.from)).number - 1
      if (lo <= first || hi > last) return false
    }
  }
  return applyDoc(view, newLines, caretLine, caretCol, false, sourceLines)
}

export function moveNode(view: EditorView, dir: 'up' | 'down'): boolean {
  if (cursorInFrontmatter(view)) return true // protected metadata — consume, no-op
  const lines = view.state.doc.toString().split('\n')
  const bs = bodyStart(lines)
  const sel = view.state.selection.main
  const curLine = view.state.doc.lineAt(sel.head)
  const i = curLine.number - 1
  const col = sel.head - curLine.from

  // Fence/comment mask (once per keystroke): fenced heading-like lines are structurally invisible.
  const fenced = fencedLineFlags(lines)

  // A multi-line selection of plain lines moves as a unit.
  const headLine = view.state.doc.lineAt(sel.from).number - 1
  const tailLine = view.state.doc.lineAt(sel.to).number - 1
  const multi = headLine !== tailLine
  // The caret on a line of a slide's head (its heading, or an id or layout line under it) moves the
  // slide: `root` is the heading. Anywhere else `root` is the caret's own line.
  const head = (x: number): { start: number; end: number } | null => headAt(lines, x, bs, fenced)
  const root = head(i)?.start ?? i
  const isStructural = levelAt(lines, root, fenced) > 0 || listMatch(lines[i]) !== null

  let block: NodeBlock
  if (multi && !isStructural) {
    block = { start: headLine, end: tailLine + 1, kind: 'para', level: 0 }
    // Selected lines move as plain lines, and a head line is never moved as one: with the caret in
    // the body and a head line in the selection nothing moves.
    // One pass: a selected line is a head line when the first selected line is one, or when a
    // heading is among the lines after it (a line under no new heading is in the head the first
    // line's heading has, and that head would then hold the first line too).
    if (head(block.start)) return false
    // (Front matter lines are never head lines, whatever they look like: the scan starts in the body.)
    for (let x = Math.max(block.start + 1, bs); x < block.end; x += 1) if (levelAt(lines, x, fenced) > 0) return false
  } else {
    block = nodeBlock(lines, root, fenced)
  }

  let sib = siblingBlock(lines, block, dir, fenced)
  if (!sib && block.kind === 'heading') {
    // No same-level sibling and the blocker is a heading boundary: cross INTO the adjacent
    // container with uniform re-levelling (spec Q5). Sections travel with their subtree. A true
    // edge (document end / above the first section) returns null → consume the key, no-op.
    const crossed = moveHeadingBlock(lines, root, dir, bs)
    if (crossed) {
      const order = lines.map((_, index) => index)
      const [start, end] = crossed.removed
      const moved = order.splice(start, end - start)
      order.splice(crossed.insertAt, 0, ...moved)
      return applyMove(view, lines, crossed.lines, crossed.caret + (i - root), col, order)
    }
    return false
  }
  if (sib && block.kind === 'para') {
    // A paragraph swaps with the line next to it. When that line is part of a head, it swaps with
    // the whole head: the paragraph lands above the heading (moving up) or under the head's last
    // line (moving down), where it lands for a heading with no id or layout line.
    const beside = head(sib.start)
    if (beside) sib = { start: beside.start, end: beside.end, kind: 'para', level: 0 }
  }
  if (!sib) {
    // No same-level sibling (e.g. the FIRST item of a list, or a top section): fall back to
    // swapping with the adjacent paragraph block, so it still moves past surrounding prose.
    // Never cross a heading boundary (that would reparent the node oddly).
    if (dir === 'up') {
      let j = block.start - 1
      while (j >= bs && isBlank(lines[j])) j -= 1
      // A head is a heading boundary as a whole: its id and layout lines are no prose to move past.
      // The run of prose above has no heading in it, so one heading is the nearest for every line of
      // it: the lines from `proseFrom` on are under its head (asked once, not once for each line).
      const proseFrom = j >= bs && levelAt(lines, j, fenced) === 0 && !listMatch(lines[j]) ? (headAbove(lines, j, bs, fenced)?.end ?? bs) : -1
      if (proseFrom >= 0 && j >= proseFrom) {
        let s = j
        while (s > bs && !isBlank(lines[s - 1]) && levelAt(lines, s - 1, fenced) === 0 && !listMatch(lines[s - 1]) && s - 1 >= proseFrom) s -= 1
        sib = { start: s, end: j + 1, kind: 'para', level: 0 }
      }
    } else {
      let j = block.end
      while (j < lines.length && isBlank(lines[j])) j += 1
      if (j < lines.length && levelAt(lines, j, fenced) === 0 && !listMatch(lines[j])) {
        let e = j
        while (e + 1 < lines.length && !isBlank(lines[e + 1]) && levelAt(lines, e + 1, fenced) === 0 && !listMatch(lines[e + 1])) e += 1
        sib = { start: j, end: e + 1, kind: 'para', level: 0 }
      }
    }
  }
  if (!sib) return false

  // Gap-preserving swap: any blank lines BETWEEN the node and its sibling stay put (they end
  // up between the two after the swap). Same-level siblings are adjacent (empty gap); the
  // paragraph fallback may have a blank-line gap.
  const order = lines.map((_, index) => index)
  let arranged: number[]
  let newBlockStart: number
  if (dir === 'up') {
    // doc order: sib, gap, block  →  block, gap, sib
    arranged = [
      ...order.slice(0, sib.start),
      ...order.slice(block.start, block.end),
      ...order.slice(sib.end, block.start),
      ...order.slice(sib.start, sib.end),
      ...order.slice(block.end)
    ]
    newBlockStart = sib.start
  } else {
    // doc order: block, gap, sib  →  sib, gap, block
    arranged = [
      ...order.slice(0, block.start),
      ...order.slice(sib.start, sib.end),
      ...order.slice(block.end, sib.start),
      ...order.slice(block.start, block.end),
      ...order.slice(sib.end)
    ]
    newBlockStart = block.start + (sib.end - block.end)
  }
  const caretLine = newBlockStart + (i - block.start)
  return applyMove(view, lines, arranged.map(index => lines[index]), caretLine, col, arranged)
}

/** The title and level-two section headings cannot be promoted through the editor command. */
export function headingPromotionReason(state: EditorState): string | undefined {
  const line = state.doc.lineAt(state.selection.main.head)
  const level = headingLevel(line.text)
  if (level === 0 || level > 2) return undefined
  return headingLevelsOfText(state.doc.toString())[line.number - 1] ? 'Sections are the top level' : undefined
}

// delta: -1 = promote (heading: fewer #, list: outdent), +1 = demote.
// `byKey`: reached from the Tab or Shift-Tab key (indentList, outdentList). The change then carries `keyTyped`, but
// only when the caret's line is the one line it changed: an item moved with the lines under it is no typing on a line.
// Every other caller (the promote and demote commands, the menu, the action bar) leaves it out.
export function reLevel(
  view: EditorView,
  delta: -1 | 1,
  withSubtree: boolean,
  byKey = false
): boolean {
  if (cursorInFrontmatter(view)) return true // protected metadata — consume, no-op
  if (slideTextTitleAt(view.state)) return true
  const blocked = delta < 0 ? headingPromotionReason(view.state) : undefined
  if (blocked) {
    notify(blocked, 'info', 'promote-heading')
    return true
  }
  const lines = view.state.doc.toString().split('\n')
  const sel = view.state.selection.main
  const curLine = view.state.doc.lineAt(sel.head)
  const i = curLine.number - 1
  const col = sel.head - curLine.from

  // Fence/comment mask: a `# comment` in a code fence is code, never a heading to re-level and
  // never the end of the subtree.
  const fenced = fencedLineFlags(lines)
  const hl = levelAt(lines, i, fenced)
  if (hl > 0) {
    const range = withSubtree ? nodeBlock(lines, i, fenced) : { start: i, end: i + 1 }
    let changed = false
    for (let j = range.start; j < range.end; j++) {
      const m = fenced[j] ? null : lines[j].match(/^(#{1,6})(\s.*)$/)
      if (!m) continue
      const n = Math.max(1, Math.min(6, m[1].length + delta))
      if (n !== m[1].length) {
        lines[j] = '#'.repeat(n) + m[2]
        changed = true
      }
    }
    return changed ? applyDoc(view, lines, i, col, false, lines.map((_, index) => index)) : false
  }

  // Non-heading lines (list item, > quote, plain paragraph, empty) promote/demote by
  // INDENTATION — so the shortcut works on any line, not just list items.
  const range = withSubtree ? nodeBlock(lines, i, fenced) : { start: i, end: i + 1 }
  let changed = false
  let others = false // a line other than the caret's was changed
  let caretCol = col
  for (let j = range.start; j < range.end; j++) {
    const was = lines[j]
    if (delta > 0) {
      // Don't indent a truly empty line into trailing whitespace unless it's the caret line.
      if (isBlank(lines[j]) && j !== i) continue
      lines[j] = INDENT + lines[j]
      if (j === i) caretCol = col + INDENT.length
    } else if (lines[j].startsWith(INDENT)) {
      lines[j] = lines[j].slice(INDENT.length)
      if (j === i) caretCol = Math.max(0, col - INDENT.length)
    } else if (/^[ \t]/.test(lines[j])) {
      lines[j] = lines[j].replace(/^[ \t]/, '')
      if (j === i) caretCol = Math.max(0, col - 1)
    }
    if (lines[j] === was) continue
    changed = true
    if (j !== i) others = true
  }
  return changed ? applyDoc(view, lines, i, caretCol, byKey && !others) : false
}

// Jump the caret to the previous / next heading (slide). Consumes the key either way.
export function jumpHeading(view: EditorView, dir: 'up' | 'down'): boolean {
  const lines = view.state.doc.toString().split('\n')
  const i = view.state.doc.lineAt(view.state.selection.main.head).number - 1
  const levels = headingLevels(lines)
  const found =
    dir === 'down'
      ? (() => { for (let j = i + 1; j < lines.length; j += 1) if (levels[j] > 0) return j; return -1 })()
      : (() => { for (let j = i - 1; j >= 0; j -= 1) if (levels[j] > 0) return j; return -1 })()
  if (found >= 0) {
    const line = view.state.doc.line(found + 1)
    view.dispatch({ selection: EditorSelection.cursor(line.from), scrollIntoView: true })
  }
  return true
}

// ── Icon-picker caret context (ADR-0021) ─────────────────────────────────────
//
// The icon picker writes a `{icon=KEY}` token onto the list row the caret is ON. The engine's
// setListItemIcon is given the caret's own LINE (`itemLine`) and the heading line of its slide:
// which lines are list items of a slide is the compiler's reading, not this file's (issue #120),
// so the engine refuses a line that is in speaker notes, in code, in a chart or under another row.
// `itemLine` is never another line than the caret's: this file does not look for a bullet above
// (it used to, and so addressed the bullet before a code fence or a notes block, or a nested
// row's parent). The line is the only address this file gives: it used to count the block's
// indent-0 list lines as well (an item number), and that count takes in rows the compiler does not
// read as items (in code, in notes, in a comment), so by number another row could be named.
//
// Returns null when the caret's own line does not look like a list row, or is under no heading (so
// the caller shows a hint rather than guessing a target).

// A line that looks like a list row at any indent. Whether it is one is the engine's to say.
const LIST_ROW_RE = /^[ \t]*(?:[-*+]|\d+[.)])\s+\S/

export interface CursorListItemContext {
  slideHeading: string // the verbatim heading line (any level ##–######)
  itemLine: number // 1-based line of the caret, a list row: the address the engine writes by
}

export function getCursorListItemContext(view: EditorView): CursorListItemContext | null {
  const lines = view.state.doc.toString().split('\n')
  const caret = view.state.doc.lineAt(view.state.selection.main.head).number - 1
  // The structural headings, as the engine's listSlideBlocks reads them (outside fences and comments).
  const levels = headingLevels(lines)

  // Heading-is-slide model: the nearest heading of ANY level (##–######) at or above the caret is
  // the enclosing slide. The engine checks the VERBATIM heading line against the slide that holds
  // the caret's line, so the whole line — `#`-prefix included — is sent.
  let headingIdx = -1
  for (let j = caret; j >= 0; j -= 1) {
    if (levels[j] > 0) { headingIdx = j; break }
  }
  if (headingIdx < 0) return null

  // Block end: the next structural heading (any level) after the slide heading, or EOF.
  let blockEnd = lines.length
  for (let j = headingIdx + 1; j < lines.length; j += 1) {
    if (levels[j] > 0) { blockEnd = j; break }
  }
  if (caret >= blockEnd) return null

  // The caret's own line, and only that line: a list row, or there is no context.
  if (caret <= headingIdx || !LIST_ROW_RE.test(lines[caret])) return null
  return { slideHeading: lines[headingIdx], itemLine: caret + 1 }
}

// ── List editing: Enter continues, Tab/Shift-Tab indent/outdent ───────────────

const LIST_RE = /^(\s*)([-*+]|\d+[.)])(\s+)(.*)$/

/** The authoring views start a list on Enter from a slide title. Raw Markdown keeps its own keys. */
export const startBodyWithBullet = Facet.define<boolean, boolean>({ combine: values => values.some(Boolean) })

function landAfterTriggerBlock(
  view: EditorView,
  lines: string[],
  headingIndex: number,
  marker = ''
): boolean {
  const target = caretLineAfterTriggerBlock(lines, headingIndex)
  if (!target) return false
  if (target.insertBlankAt !== null) {
    // Two cases: append '\n' at doc end (caret after it), or open a fresh line by inserting
    // '\n' at the START of the following line (caret at that start, i.e. on the new blank line).
    const atDocEnd = target.insertBlankAt >= lines.length
    const at = atDocEnd
      ? view.state.doc.length
      : view.state.doc.line(target.insertBlankAt + 1).from // doc.line is 1-based
    return openBodyLine(view, at, atDocEnd, marker)
  }
  const at = view.state.doc.line(target.targetLine + 1).from
  if (!slideTextTitleAt(view.state) && objectStartsAt(view, at)) return openLineAboveObject(view, at, marker)
  return moveToBodyLine(view, at, marker)
}

function openBodyLine(view: EditorView, at: number, atDocEnd: boolean, marker = ''): boolean {
  const focus = currentFocusRange(view.state)
  // The start of the next heading is outside the focused slide. Insert at
  // the previous line's end so the new body line belongs to this slide.
  const beforeNextHeading = !!focus && at === focus.to + 1
  const from = beforeNextHeading ? at - 1 : at
  const after = atDocEnd || beforeNextHeading
  view.dispatch({
    changes: { from, insert: after ? '\n' + marker : marker + '\n' },
    selection: EditorSelection.cursor(from + marker.length + Number(after)),
    ...typedByKey()
  })
  return true
}

function moveToBodyLine(view: EditorView, at: number, marker = ''): boolean {
  const focus = currentFocusRange(view.state)
  const line = view.state.doc.lineAt(at)
  if (focus && at === focus.to + 1 && (marker || slideTextTitleAt(view.state))) {
    return openBodyLine(view, at, false, marker)
  }
  if (marker && !line.text.trim()) {
    view.dispatch({
      changes: { from: at, to: line.to, insert: marker },
      selection: EditorSelection.cursor(at + marker.length),
      ...typedByKey()
    })
    return true
  }
  view.dispatch({ selection: EditorSelection.cursor(at) })
  return true
}

// The slide's first body line is an object (a table, a chat, a page): Enter from the title opens a
// new line between the title and the object, with a blank line before the object, instead of
// selecting it. Without this there is no line above such an object to type on.
function objectStartsAt(view: EditorView, pos: number): boolean {
  return objectBlocksIn(view.state).some((block) => block.from === pos)
}

function openLineAboveObject(view: EditorView, at: number, marker = ''): boolean {
  view.dispatch({
    changes: { from: at, insert: marker + '\n\n' },
    selection: EditorSelection.cursor(at + marker.length),
    scrollIntoView: true,
    ...typedByKey()
  })
  return true
}

function landAfterUnstampedHeading(
  view: EditorView,
  lines: string[],
  headingIndex: number,
  marker: string
): boolean {
  const next = headingIndex + 1
  if (next >= lines.length) return openBodyLine(view, view.state.doc.length, true, marker)
  const at = view.state.doc.line(next + 1).from
  if (headingLevel(lines[next]) > 0) return openBodyLine(view, at, false, marker)
  if (!slideTextTitleAt(view.state) && objectStartsAt(view, at)) return openLineAboveObject(view, at, marker)
  return moveToBodyLine(view, at, marker)
}

/** The Plain view reads every caret before a title's first visible character as the title's start
 *  (its `##` marks are hidden, so a click there lands after them); the Markdown view only column 0. */
export const titleStartPastMarks = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) })

/** The caret is at the very start of the slide title on `line` (`##` to `######`, with text after the
 *  marks): before its marks, or (Plain view) anywhere up to its first visible letter. The talk's `#`
 *  title keeps its own Enter, and marks with no text yet are a title being typed, whose Enter goes on
 *  to the body. */
function caretAtTitleStart(view: EditorView, line: { from: number; to: number; text: string }, head: number): boolean {
  const marks = /^#{2,6}[ \t]+/.exec(line.text)?.[0].length ?? 0
  if (!marks || line.text.slice(marks).trim() === '') return false
  if (head === line.from) return true
  return view.state.facet(titleStartPastMarks) && head > line.from && head <= titleFirstVisible(view.state, line, line.from + marks)
}

// The opening marks the Plain view hides in front of a title's text (plainView/conceal.ts hides the same
// ones): `**` and `*`/`_` of emphasis, `~~` of strikethrough, the backticks of code, the `[` of a link,
// and TalkWeaver's own `==`, `~~` and `++`, nested in any order.
const OPENING_MARKS: Record<string, string> = {
  StrongEmphasis: 'EmphasisMark', Emphasis: 'EmphasisMark', Strikethrough: 'StrikethroughMark', InlineCode: 'CodeMark', Link: 'LinkMark'
}

/** Where the title's first visible character starts: past every hidden opening mark at the start of its
 *  text. A picture or icon at the start is visible, so the text starts before it. */
export function titleFirstVisible(state: EditorState, line: { from: number; to: number; text: string }, textFrom: number): number {
  const tree = ensureSyntaxTree(state, line.to, 50) ?? syntaxTree(state)
  const own = inlineMarkRanges(line.text).map(({ from }) => line.from + from)
  let at = textFrom
  for (let guard = 0; guard < 32 && at < line.to; guard += 1) {
    if (own.includes(at + 2)) { at += 2; continue }
    let next = at
    for (let node: SyntaxNode | null = tree.resolveInner(at, 1); node; node = node.parent) {
      if (node.from !== at) break
      const mark = OPENING_MARKS[node.name]
      if (!mark) continue
      const opening = node.getChild(mark)
      // A link is hidden only with its address (`[text](address)`), as the Plain view shows it.
      if (!opening || opening.from !== at || (node.name === 'Link' && !node.getChild('URL'))) continue
      next = opening.to
      break
    }
    if (next === at) break
    at = next
  }
  return at
}

// Enter at the very start of a title: a new empty line above it, the caret on that line, the title
// itself untouched (the way a new slide is begun above one). In Slide Focus the line above the
// focused slide's title is outside the band, so there the ordinary rule below holds.
function openLineAboveTitle(view: EditorView, line: { from: number }): boolean {
  const focus = currentFocusRange(view.state)
  if (focus && line.from <= focus.from) return false
  view.dispatch({
    changes: { from: line.from, insert: '\n' },
    selection: EditorSelection.cursor(line.from),
    scrollIntoView: true,
    ...typedByKey()
  })
  return true
}

// Enter in a canonical slide heading: at its very start (column 0; in the Plain view anywhere before
// the title's first visible character) a new empty line above the title, the caret on it. Anywhere
// else in the heading: skip over the protected Trigger block onto the
// first body line. A newly typed heading without a Trigger block lands on or creates its body line.
// `headings` says which lines the rule covers: the app binds it for `##`–`######` followed by a
// space. The Plain view calls it with its own answer to "is this line a heading"
// (shared/plain-view-heading-line.ts: every level, any whitespace after the marks) for a title that
// has hidden text (a hidden tail, or a hidden layout line under it; plainView/guardKeys.ts), so the
// two share one rule.
// A line `headings` does not cover (as the app binds it: the talk's title, level 1) gets the
// ordinary Enter, with one exception: at the END of a title that has id or layout lines under it,
// the new empty line and the caret go after those lines, so they stay directly under the title
// (headingEndInsert.ts). The Plain view is asked first (headingEnterOwners): on a title it hides
// text of, its own rule above is the one that holds (the caret onto the body line, a blank line
// made only when there is none), and this command runs before the Plain view's own Enter binding.
export const headingEnterOwners = Facet.define<(view: EditorView) => boolean>()
export const goToSectionChild = Facet.define<(line: number) => void>()
export const markdownHeadingEnter = Facet.define<boolean, boolean>({ combine: values => values.some(Boolean) })

/** Slide text edits one existing title. Both Return keys go to its body. */
export function enterFromSlideTextTitle(view: EditorView): boolean {
  const title = slideTextTitleAt(view.state)
  if (!title || view.state.readOnly || view.composing || view.compositionStarted) return false
  const { doc } = view.state
  const lines = doc.toString().split('\n')
  const heading = title.number - 1
  const focus = currentFocusRange(view.state)
  const firstBody = logicalTriggerBlockAfterHeading(lines, heading)?.end ?? title.number
  const lastLine = focus ? doc.lineAt(focus.to).number : title.number
  const startList = view.state.facet(startBodyWithBullet) && headingLevel(title.text) >= 3
    && lines.slice(firstBody, lastLine).every(line => !line.trim())
  const marker = startList ? '- ' : ''
  return landAfterTriggerBlock(view, lines, heading, marker) || landAfterUnstampedHeading(view, lines, heading, marker)
}

export function enterFromHeading(view: EditorView, headings: { test(line: string): boolean } = PROTECTED_HEADING_RE): boolean {
  if (slideTextTitleAt(view.state)) return enterFromSlideTextTitle(view)
  const sel = view.state.selection.main
  if (hasOpenObjectBlock(view.state)) return false
  const lines = view.state.doc.toString().split('\n')
  const fenced = fencedLineFlags(lines)
  if (!sel.empty) {
    // Plain view: a click at the very start of a title can leave its hidden marks selected; that is
    // still the start of the title.
    const at = view.state.doc.lineAt(sel.from)
    if (view.state.selection.ranges.length === 1 && view.state.facet(titleStartPastMarks) && headings.test(at.text)
      && !fenced[at.number - 1] && !view.composing && !view.compositionStarted
      && caretAtTitleStart(view, at, sel.from) && caretAtTitleStart(view, at, sel.to) && openLineAboveTitle(view, at)) return true
    return selectionIntersectsLines(view, sel.from, sel.to, (index) =>
      !fenced[index] && headings.test(lines[index])
    )
  }
  const line = view.state.doc.lineAt(sel.head)
  if (view.state.facet(markdownHeadingEnter) && view.state.selection.ranges.length === 1 &&
      sel.head === line.to && headingLevel(line.text) > 0 && !fenced[line.number - 1] &&
      !cursorInFrontmatter(view) && !view.state.readOnly && !view.composing && !view.compositionStarted) {
    if (headings.test(line.text)) {
      const headingIndex = line.number - 1
      return landAfterTriggerBlock(view, lines, headingIndex)
        || landAfterUnstampedHeading(view, lines, headingIndex, '')
    }
    if (insertAtHeadingEnd(view, '\n', 'input.type')) return true
    view.dispatch({
      changes: { from: line.to, insert: '\n' },
      selection: EditorSelection.cursor(line.to + 1),
      scrollIntoView: true,
      ...typedByKey()
    })
    return true
  }
  if (!headings.test(line.text)) {
    return view.state.facet(headingEnterOwners).some((own) => own(view)) || insertAtHeadingEnd(view, '\n', 'input')
  }
  if (fenced[line.number - 1]) return false
  // (Not while an input method is composing: its Enter confirms the composition.)
  if (!view.composing && !view.compositionStarted && caretAtTitleStart(view, line, sel.head) && openLineAboveTitle(view, line)) return true
  const layout = plainFactsOf(view.state.doc).compiler.slideLayouts.get(line.number - 1)
  // In Markdown, Enter just after the marks opens the body, including on a divider.
  const afterMarkdownMarks = view.state.facet(markdownHeadingEnter) && sel.head === line.from + headingLevel(line.text)
  if (layout?.divider && !afterMarkdownMarks) {
    const first = layout.keptChildren[0]
    if (first != null) {
      const navigate = view.state.facet(goToSectionChild)[0]
      if (navigate) navigate(first + 1)
      else if (!currentFocusRange(view.state)) {
        view.dispatch({ selection: { anchor: view.state.doc.line(first + 1).from }, scrollIntoView: true })
      }
    }
    return true // Empty sections offer Add its first slide in the Slide view.
  }
  const marker = view.state.facet(startBodyWithBullet) && headingLevel(line.text) >= 2 ? '- ' : ''
  return landAfterTriggerBlock(view, lines, line.number - 1, marker)
    || landAfterUnstampedHeading(view, lines, line.number - 1, marker)
}

function canonicalTriggerHeading(
  lines: string[],
  fenced: boolean[],
  triggerIndex: number
): number | null {
  if (!TRIGGER_LINE_RE.test(lines[triggerIndex].trim())) return null
  for (let index = triggerIndex - 1; index >= 0; index -= 1) {
    if (fenced[index]) continue
    if (headingLevel(lines[index]) === 0) continue
    if (!PROTECTED_HEADING_RE.test(lines[index])) return null
    const block = logicalTriggerBlockAfterHeading(lines, index)
    return block?.start === triggerIndex ? index : null
  }
  return null
}

function selectionIntersectsLines(
  view: EditorView,
  from: number,
  to: number,
  matches: (lineIndex: number) => boolean
): boolean {
  const first = view.state.doc.lineAt(from).number
  const last = view.state.doc.lineAt(Math.max(from, to - 1)).number
  for (let number = first; number <= last; number += 1) {
    const line = view.state.doc.line(number)
    if (from >= line.to || to <= line.from) continue
    if (matches(number - 1)) return true
  }
  return false
}

// The second non-consuming Enter command protects structural lines other than the heading:
// the canonical Trigger line lands in the slide body, while a compiler-recognised block token
// lands in the first list item it owns.
export function enterFromProtectedLine(view: EditorView): boolean {
  const sel = view.state.selection.main
  if (hasOpenObjectBlock(view.state)) return false
  const lines = view.state.doc.toString().split('\n')
  const fenced = fencedLineFlags(lines)
  if (!sel.empty) {
    return selectionIntersectsLines(view, sel.from, sel.to, (index) => {
      if (fenced[index]) return false
      return canonicalTriggerHeading(lines, fenced, index) !== null
        || chartObjectTokenAt(lines, index) !== null
    })
  }
  const line = view.state.doc.lineAt(sel.head)
  const lineIndex = line.number - 1
  if (fenced[lineIndex]) return false

  const headingIndex = canonicalTriggerHeading(lines, fenced, lineIndex)
  if (headingIndex !== null) return landAfterTriggerBlock(view, lines, headingIndex)

  const token = chartObjectTokenAt(lines, lineIndex)
  if (!token) return false
  view.dispatch({
    selection: EditorSelection.cursor(view.state.doc.line(token.listStart + 1).from)
  })
  return true
}

// Enter on a list item: continue the list (new marker, ordered numbers increment). An empty
// item outdents one level, or exits the list when already at column 0.
export function continueList(view: EditorView): boolean {
  const sel = view.state.selection.main
  if (!sel.empty) return false
  const line = view.state.doc.lineAt(sel.head)
  const m = line.text.match(LIST_RE)
  if (!m) return false
  const [, indent, marker, space, rest] = m
  if (rest.trim() === '') {
    // empty item → outdent one level, or clear the marker (exit) at column 0
    const insert = indent.length >= INDENT.length ? indent.slice(INDENT.length) : ''
    view.dispatch({
      changes: { from: line.from, to: line.to, insert },
      selection: EditorSelection.cursor(line.from + insert.length),
      ...typedByKey()
    })
    return true
  }
  let nextMarker = marker
  const om = marker.match(/^(\d+)([.)])$/)
  if (om) nextMarker = String(parseInt(om[1], 10) + 1) + om[2]
  const insert = '\n' + indent + nextMarker + space
  view.dispatch({
    changes: { from: sel.head, insert },
    selection: EditorSelection.cursor(sel.head + insert.length),
    ...typedByKey()
  })
  return true
}

// Enter on a quotation line that holds only its marker (`>`, `> `, `> > `, trailing spaces): the second Enter leaves the
// quotation. The marker line becomes an empty line and the caret goes to an empty line below it, so text typed next is not
// read as a continuation of the quotation paragraph. A blank line already below stands as that line when another blank line or the document's end follows it (no blank is piled on).
// What the markdown language's own Enter would do here takes three presses (it leaves `>` and opens another `> ` first).
// In Slide Focus, on the last line of the focused slide, it is declined (the caret would land outside the band).
// A quotation inside a list item and a `>` line in a code block are left to what handles them today (declined here).
const QUOTE_MARKER_ONLY_RE = /^ {0,3}(?:>[ \t]*)+$/
function inQuotation(view: EditorView, pos: number): boolean {
  let quoted = false
  for (let node: { name: string; parent: unknown } | null = syntaxTree(view.state).resolveInner(pos, -1); node; node = node.parent as typeof node) {
    if (node.name === 'Blockquote') quoted = true
    else if (node.name === 'ListItem' || node.name === 'FencedCode' || node.name === 'CodeBlock') return false
  }
  return quoted
}

export function leaveQuotation(view: EditorView): boolean {
  const sel = view.state.selection.main
  if (!sel.empty) return false
  const line = view.state.doc.lineAt(sel.head)
  if (!QUOTE_MARKER_ONLY_RE.test(line.text)) return false
  if (!inQuotation(view, line.to)) return false
  const below = line.number < view.state.doc.lines ? view.state.doc.line(line.number + 1) : null
  // The blank below is reused only when another blank line or the end of the document follows it. Otherwise the caret's
  // line would sit directly above the next content with no blank between.
  const afterBelow = below && below.number < view.state.doc.lines ? view.state.doc.line(below.number + 1) : null
  if (below && isBlank(below.text) && (!afterBelow || isBlank(afterBelow.text))) {
    view.dispatch({
      changes: { from: line.from, to: line.to },
      selection: EditorSelection.cursor(below.from - line.length),
      ...typedByKey()
    })
    return true
  }
  view.dispatch({
    changes: { from: line.from, to: line.to, insert: '\n' },
    selection: EditorSelection.cursor(line.from + 1),
    ...typedByKey()
  })
  return true
}

// Shift-Enter on a quotation line: a new paragraph inside the quotation. The text after the caret moves to a new line and a
// bare marker line (the markers without a trailing space) goes between: `> First.` becomes `> First.`, `>`, `> |`. On a
// marker-only line (after one Enter) that line becomes the bare marker and the new `> ` line goes below it. Anywhere else
// (not a quotation line, a list item, a code block) it declines and Shift-Enter does what it does today.
const QUOTE_LINE_RE = /^( {0,3})((?:>[ \t]*)+)/
export function newQuotationParagraph(view: EditorView): boolean {
  const sel = view.state.selection.main
  if (!sel.empty) return false
  const line = view.state.doc.lineAt(sel.head)
  const m = line.text.match(QUOTE_LINE_RE)
  if (!m || sel.head - line.from < m[0].trimEnd().length) return false
  if (!inQuotation(view, line.to)) return false
  const bare = m[1] + m[2].trimEnd()
  const insert = bare + '\n' + bare + ' '
  if (line.text.length === m[0].length) {
    // marker-only line: it becomes the bare marker, the new `> ` line goes below it
    view.dispatch({
      changes: { from: line.from, to: line.to, insert },
      selection: EditorSelection.cursor(line.from + insert.length),
      ...typedByKey()
    })
    return true
  }
  // the break goes at the caret; spaces either side of it go, so the tail starts right after the marker and its space
  let from = sel.head
  while (from > line.from + m[0].trimEnd().length && /[ \t]/.test(line.text[from - line.from - 1])) from -= 1
  let to = sel.head
  while (to < line.to && /[ \t]/.test(line.text[to - line.from])) to += 1
  view.dispatch({
    changes: { from, to, insert: '\n' + insert },
    selection: EditorSelection.cursor(from + 1 + insert.length),
    ...typedByKey()
  })
  return true
}

// Tab indents a list item or inserts an indent in prose. Headings keep their source whitespace.
export function indentList(view: EditorView): boolean {
  const { doc, selection } = view.state
  const at = selection.main.head
  const line = doc.lineAt(at)
  if (listMatch(line.text)) return reLevel(view, 1, true, true)
  if (headingLevel(line.text) && headingLevelsOfText(doc.toString())[line.number - 1]) return true
  view.dispatch({ changes: { from: at, insert: INDENT }, selection: EditorSelection.cursor(at + INDENT.length), ...typedByKey() })
  return true
}

// Shift-Tab: outdent the list item (+ subtree), or strip one leading indent on any line.
export function outdentList(view: EditorView): boolean {
  const line = view.state.doc.lineAt(view.state.selection.main.head)
  if (listMatch(line.text) || /^[ \t]/.test(line.text)) return reLevel(view, -1, true, true)
  return false
}

// Relocate the heading-block at `fromLine` to before the heading-block at `toLine` (1-based), for the
// Slides organizer's drag-drop. Uses minimalChange to preserve CodeMirror's scroll anchor
// (a full from:0,to:end replace drops it, snapping the viewport to the top).
export function moveBlockTo(view: EditorView, fromLine: number, toLine: number): boolean {
  const text = view.state.doc.toString()
  const next = relocateBlock(text, fromLine, toLine)
  if (next === text) return false
  const ch = minimalChange(text, next)
  view.dispatch({ changes: { from: ch.from, to: ch.to, insert: ch.insert } })
  return true
}

// The organizer's other two drop targets, same single minimal change (one undo step) as moveBlockTo.
function dispatchRelocated(view: EditorView, text: string, next: string): boolean {
  if (next === text) return false
  const ch = minimalChange(text, next)
  view.dispatch({ changes: { from: ch.from, to: ch.to, insert: ch.insert } })
  return true
}
// Move the heading-block at `fromLine` to the end of the talk.
export function moveBlockToEnd(view: EditorView, fromLine: number): boolean {
  const text = view.state.doc.toString()
  return dispatchRelocated(view, text, relocateBlockToEnd(text, fromLine))
}
// Move the heading-block at `fromLine` into the section headed at `sectionLine`, as its last slide.
export function moveBlockInto(view: EditorView, fromLine: number, sectionLine: number): boolean {
  const text = view.state.doc.toString()
  return dispatchRelocated(view, text, relocateBlockInto(text, fromLine, sectionLine))
}

// Delete the slide under the caret: the nearest heading at/above plus everything until the
// next heading of the same-or-shallower level. This is THE sanctioned way to remove a slide —
// the Trigger line (with its {id=…}) is protected against direct deletion (idProtect
// changeFilter), and this command passes that guard because the change swallows the heading.
// Undoable via the editor history like any edit.
export function deleteSlideAtCursor(view: EditorView): boolean {
  if (cursorInFrontmatter(view)) return true // protected metadata — consume, no-op
  const lines = view.state.doc.toString().split('\n')
  const bs = bodyStart(lines)
  const caret = view.state.doc.lineAt(view.state.selection.main.head).number - 1
  let headingIdx = -1
  // Fence/comment mask: a `# comment` in the slide's fenced code is not its heading and does not
  // end its block, so the whole slide goes, its fences closed.
  const fenced = fencedLineFlags(lines)
  for (let i = caret; i >= bs; i -= 1) {
    if (levelAt(lines, i, fenced) > 0) { headingIdx = i; break }
  }
  if (headingIdx < 0) return true // not on a slide — consume, no-op
  const block = nodeBlock(lines, headingIdx, fenced)
  const from = view.state.doc.line(block.start + 1).from
  // Take the trailing newline too (unless the block ends the doc), so no blank residue is left.
  const to = block.end >= view.state.doc.lines ? view.state.doc.length : view.state.doc.line(block.end + 1).from
  view.dispatch({
    changes: { from, to, insert: '' },
    selection: EditorSelection.cursor(Math.min(from, view.state.doc.length)),
    annotations: isolateHistory.of('full'),
    userEvent: 'delete.slide',
    scrollIntoView: true
  })
  return true
}

// Command: set the quote form of the quote slide under the caret (palette: "Quote form: Tweet"). The write is
// `set-quote-form` (layout-verbs), applied as one minimal change so it is one undo step and the caret stays.
export function setQuoteFormAtCursor(view: EditorView, form: QuoteFormChoice, compiledLayoutAt?: (headingLine: number) => string | undefined): boolean {
  if (cursorInFrontmatter(view)) return true // protected metadata: consume, no-op
  const text = view.state.doc.toString()
  const lines = text.split('\n')
  const bs = bodyStart(lines)
  const caret = view.state.doc.lineAt(view.state.selection.main.head).number - 1
  let headingIdx = -1
  const levels = headingLevels(lines)
  for (let i = caret; i >= bs; i -= 1) {
    if (levels[i] > 0) { headingIdx = i; break }
  }
  if (headingIdx < 0) {
    notify('Put the cursor on a quote slide to set its quote form.', 'info', 'quote-form')
    return true
  }
  try {
    const next = setQuoteForm(text, { headingLine: headingIdx + 1 }, form, compiledLayoutAt?.(headingIdx + 1)).outline
    if (next === text) return true
    const ch = minimalChange(text, next)
    // No userEvent, like the Inspector's option commit: a programmatic write is not typing, and an `input.*`
    // event sends it through the protected-token guard, which refused any span that reached the `{id=…}` token.
    view.dispatch({ changes: { from: ch.from, to: ch.to, insert: ch.insert } })
  } catch (error) {
    if (!(error instanceof LayoutVerbError)) throw error
    notify('The quote form applies to a quote slide. This slide is not a quote.', 'info', 'quote-form')
  }
  return true
}

// Command: apply position normalisation plus the flagged duplicate-layout collapse through the
// whole-doc replace channel (preserving caret + scroll via minimalChange).
export function normalizeTriggersCommand(view: EditorView): boolean {
  const old = view.state.doc.toString()
  const layoutResult = collapseDuplicateLayouts(normalizePositions(old))
  const keyResult = collapseDuplicateKeys(layoutResult.text)
  const tokenChanges = [...layoutResult.tokenChanges, ...keyResult.tokenChanges]
  const next = keyResult.text
  if (next === old) return false // nothing to do
  const ch = minimalChange(old, next)
  view.dispatch({ changes: { from: ch.from, to: ch.to, insert: ch.insert } })
  if (tokenChanges.length > 0) {
    notify(
      `Normalised. Collapsed ${tokenChanges.length} duplicate trigger token(s).`,
      'success',
      'normalise-trigger-lines'
    )
  }
  return true
}

// Ctrl-Shift-Up / Ctrl-Shift-Down: turn the current line into a heading whose level matches
// the previous heading ('same') or is one deeper ('sub'). Works on any line (empty, text,
// list, quote) — strips the existing prefix first.
export function setHeadingFromPrevious(view: EditorView, mode: 'same' | 'sub'): boolean {
  if (cursorInFrontmatter(view)) return true // protected metadata — consume, no-op
  const lines = view.state.doc.toString().split('\n')
  const sel = view.state.selection.main
  const i = view.state.doc.lineAt(sel.head).number - 1
  let prevLevel = 0
  const levels = headingLevels(lines)
  for (let j = i - 1; j >= 0; j--) {
    const hl = levels[j]
    if (hl > 0) { prevLevel = hl; break }
  }
  let newLevel = mode === 'same' ? prevLevel || 1 : prevLevel ? prevLevel + 1 : 2
  newLevel = Math.max(1, Math.min(6, newLevel))
  // strip an existing heading / list-marker / blockquote prefix to get the bare text
  const text = lines[i].replace(/^(\s*)(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?)?/, '')
  lines[i] = '#'.repeat(newLevel) + ' ' + text
  return applyDoc(view, lines, i, newLevel + 1)
}
