import { EditorView } from '@codemirror/view'
import { gotoLine } from '@codemirror/search'
import { redoWithSave, undoWithSave } from '../extensions/savedTextAdoption'
import { runActionBarEditing } from '../components/actionBar/editing-command'
import { EditorSelection, type StateCommand } from '@codemirror/state'
import { shortcutById } from '../../../shared/shortcut-registry'
import { taskGroupLabel } from '../../../shared/task-groups'
import { notify } from '../lib/notify'
import {
  closeOpenObject,
  deleteSelectedObject,
  hasOpenObjectBlock,
  openSelectedObject,
  runLineCommand,
  toggleExpandedObjectAtSelection,
  toggleRawObjectAtSelection
} from '../extensions/objectBlocks/field'
import {
  deleteCommentAtCaret,
  discardOpenObject,
  insertSpeakerNotes
} from '../extensions/objectBlocks/commands'
import {
  moveNode,
  reLevel,
  enterFromHeading,
  enterFromProtectedLine,
  continueList,
  leaveQuotation,
  newQuotationParagraph,
  indentList,
  outdentList,
  setHeadingFromPrevious,
  jumpHeading,
  deleteSlideAtCursor
} from '../extensions/outliner'

export interface EditorCommand {
  id: string
  label: string
  category: string
  keys: string
  shortcutId: string
  unbound: boolean
  /** A command whose key a DOM surface dispatches (the slide picker, the workspace), not the
   *  editor: listed and rebindable in Settings like the rest, but never a CodeMirror binding —
   *  a plain-letter default such as O must not stop that letter being typed in the editor. */
  surface?: true
  run: (view: EditorView) => boolean
}

function delimiterRunFromStart(text: string, character: string): number {
  let length = 0
  while (text[length] === character) length += 1
  return length
}

function delimiterRunFromEnd(text: string, character: string): number {
  let length = 0
  while (text[text.length - length - 1] === character) length += 1
  return length
}

function delimiterRunBefore(view: EditorView, position: number, character: string): number {
  let length = 0
  while (
    position - length - 1 >= 0
    && view.state.sliceDoc(position - length - 1, position - length) === character
  ) length += 1
  return length
}

function delimiterRunAfter(view: EditorView, position: number, character: string): number {
  let length = 0
  while (
    position + length < view.state.doc.length
    && view.state.sliceDoc(position + length, position + length + 1) === character
  ) length += 1
  return length
}

function hasExactMarkerLayer(marker: string, before: number, after: number): boolean {
  // Three stars are bold + italic, while two are bold only. Odd star runs therefore carry the
  // single-star layer; removing one preserves every paired bold layer underneath.
  if (marker === '*') return before === after && before % 2 === 1
  // A paired layer also exists inside a longer balanced run: *** is bold wrapped around italic,
  // so removing ** leaves *, symmetrically with removing * from the same run.
  if (marker === '**') return before === after && before >= marker.length
  return before === marker.length && after === marker.length
}

function markerLayerRuns(text: string, marker: string): Array<{ from: number; to: number }> {
  const character = marker[0]
  const runs = []
  let cursor = 0
  while (cursor < text.length) {
    if (text[cursor] !== character) {
      cursor += 1
      continue
    }
    const from = cursor
    while (text[cursor] === character) cursor += 1
    const length = cursor - from
    const carriesLayer = marker === '*'
      ? length % 2 === 1
      : marker === '**'
        ? length >= marker.length
        : length === marker.length
    if (carriesLayer) runs.push({ from, to: cursor })
  }
  return runs
}

function toggleInlineMarker(
  marker: string,
  invalidSelection?: { test: (selection: string) => boolean; message: string }
) {
  return (view: EditorView): boolean => {
    const n = marker.length
    const isPairedSurroundingLayer = (
      range: typeof view.state.selection.main,
      selection: string,
      before: number,
      after: number
    ): boolean => {
      if (
        selection.includes(marker)
        || !hasExactMarkerLayer(marker, before, after)
      ) return false
      const line = view.state.doc.lineAt(range.from)
      if (range.to > line.to) return false
      const pairedRuns = markerLayerRuns(line.text, marker)
        .map((run) => ({ from: line.from + run.from, to: line.from + run.to }))
      const beforeIndex = pairedRuns.findIndex((run) => run.to === range.from)
      const afterIndex = pairedRuns.findIndex((run) => run.from === range.to)
      return beforeIndex >= 0
        && beforeIndex % 2 === 0
        && afterIndex === beforeIndex + 1
    }
    const canUnwrap = (range: typeof view.state.selection.main): boolean => {
      if (range.empty) return false
      const selection = view.state.sliceDoc(range.from, range.to)
      const character = marker[0]
      return (
        selection.length >= 2 * n
        && hasExactMarkerLayer(
          marker,
          delimiterRunFromStart(selection, character),
          delimiterRunFromEnd(selection, character)
        )
      ) || isPairedSurroundingLayer(
        range,
        selection,
        delimiterRunBefore(view, range.from, character),
        delimiterRunAfter(view, range.to, character)
      )
    }
    let refusedRange = false
    const tr = view.state.changeByRange((range) => {
      if (range.empty) {
        return { changes: { from: range.from, insert: marker + marker }, range: EditorSelection.cursor(range.from + n) }
      }
      const selection = view.state.sliceDoc(range.from, range.to)
      if (invalidSelection?.test(selection) && !canUnwrap(range)) {
        refusedRange = true
        return { range }
      }
      const character = marker[0]
      const selectedLayer = selection.length >= 2 * n && hasExactMarkerLayer(
        marker,
        delimiterRunFromStart(selection, character),
        delimiterRunFromEnd(selection, character)
      )
      if (selectedLayer) {
        const inner = selection.slice(n, -n)
        return {
          changes: { from: range.from, to: range.to, insert: inner },
          range: EditorSelection.range(range.from, range.from + inner.length)
        }
      }
      const surroundingLayer = isPairedSurroundingLayer(
        range,
        selection,
        delimiterRunBefore(view, range.from, character),
        delimiterRunAfter(view, range.to, character)
      )
      if (surroundingLayer) {
        return {
          changes: [
            { from: range.from - n, to: range.from },
            { from: range.to, to: range.to + n }
          ],
          range: EditorSelection.range(range.from - n, range.to - n)
        }
      }
      const whitespace = selection.match(/^(\s*)([\s\S]*?\S)(\s*)$/)
      if (whitespace) {
        const [, leading, inner, trailing] = whitespace
        const insert = `${leading}${marker}${inner}${marker}${trailing}`
        const innerFrom = range.from + leading.length + n
        return {
          changes: { from: range.from, to: range.to, insert },
          range: EditorSelection.range(innerFrom, innerFrom + inner.length)
        }
      }
      return {
        changes: { from: range.from, to: range.to, insert: `${marker}${selection}${marker}` },
        range: EditorSelection.range(range.from + n, range.to + n)
      }
    })
    if (refusedRange && invalidSelection) notify(invalidSelection.message, 'warning')
    view.dispatch(view.state.update(tr, { scrollIntoView: true, userEvent: 'input' }))
    return true
  }
}

export const toggleBold = toggleInlineMarker('**')
export const toggleItalic = toggleInlineMarker('*')
export const toggleInlineCode = toggleInlineMarker('`', {
  test: (selection) => selection.includes('`'),
  message: "Inline code can't contain backticks"
})
export const toggleHighlight = toggleInlineMarker(
  '==',
  {
    test: (selection) => /[=\n]/.test(selection),
    message: "Highlight can't span = characters / line breaks"
  }
)
export const toggleStrikethrough = toggleInlineMarker(
  '~~',
  {
    test: (selection) => /[~\n]/.test(selection),
    message: "Strikethrough can't span ~ characters / line breaks"
  }
)
export const toggleUnderline = toggleInlineMarker(
  '++',
  {
    test: (selection) => /[+\n]/.test(selection),
    message: "Underline can't span + characters / line breaks"
  }
)

export function isHttpUrl(text: string): boolean {
  if (!text || text !== text.trim() || /\s/.test(text)) return false
  try {
    const url = new URL(text)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

/** Clipboard I/O stays outside this transaction so every caller shares one formatting path. */
export function insertMarkdownLinkFromClipboard(clipboardText: string): StateCommand {
  return ({ state, dispatch }) => {
    const useClipboard = isHttpUrl(clipboardText)
    const target = useClipboard ? clipboardText : ''
    const transaction = state.changeByRange((range) => {
      const label = state.sliceDoc(range.from, range.to)
      const insert = `[${label}](${target})`
      const labelFrom = range.from + 1
      const urlFrom = range.from + label.length + 3
      return {
        changes: { from: range.from, to: range.to, insert },
        range: useClipboard && !range.empty
          ? EditorSelection.cursor(range.from + insert.length)
          : useClipboard || range.empty
            ? EditorSelection.range(labelFrom, labelFrom + label.length)
            : EditorSelection.cursor(urlFrom)
      }
    })
    dispatch(state.update(transaction, {
      userEvent: 'input',
      scrollIntoView: true
    }))
    return true
  }
}

export function insertLink(view: EditorView): boolean {
  void (navigator.clipboard?.readText?.() ?? Promise.resolve(''))
    .then(
      (clip) => {
        // Clipboard access yields to the event loop; object editing can open while it is pending.
        // Re-check at dispatch time so inline formatting never lands inside the newly open shell.
        if (hasOpenObjectBlock(view.state)) return
        insertMarkdownLinkFromClipboard(clip)(view)
      },
      () => notify('Couldn’t read the clipboard — paste with ⌘V instead.', 'warning')
    )
  return true
}

const consume =
  (fn: (view: EditorView) => unknown) =>
  (view: EditorView): boolean => {
    fn(view)
    return true
  }

function command(id: string, run: (view: EditorView) => boolean, registryId = `editor.${id}`): EditorCommand {
  const shortcut = shortcutById(registryId)
  return {
    id,
    label: shortcut.label,
    category: taskGroupLabel(registryId),
    keys: shortcut.codes[0] ?? '',
    shortcutId: registryId,
    unbound: shortcut.unbound === true,
    run
  }
}

// A surface command (talk search 08): its owner matches the key with eventMatchesEffectiveShortcut
// (keymap/store.ts) under this local id, so a Settings rebind takes effect there. Settings groups
// them under "Slide picker".
function surfaceCommand(id: string, registryId: string): EditorCommand {
  const shortcut = shortcutById(registryId)
  return {
    id,
    label: shortcut.label,
    category: taskGroupLabel(registryId),
    keys: shortcut.codes[0] ?? '',
    shortcutId: registryId,
    unbound: shortcut.unbound === true,
    surface: true,
    run: () => false
  }
}

// shortcut-id: app.sidebar-talks app.sidebar-outline app.sidebar-toggle
// shortcut-id: editor.move-up editor.move-down editor.promote editor.demote
// shortcut-id: editor.promote-subtree editor.demote-subtree editor.heading-same editor.heading-sub
// shortcut-id: editor.jump-prev editor.jump-next editor.delete-slide editor.object-edit editor.object-raw editor.object-finish editor.object-leave editor.object-expand editor.object-discard editor.object-delete editor.delete-comment editor.insert-notes editor.title-continue editor.protected-line-continue editor.list-continue
// shortcut-id: editor.quote-paragraph editor.list-indent editor.list-outdent editor.bold
// shortcut-id: editor.italic editor.inline-code editor.highlight editor.link
// The line commands (lists, heading levels, indenting, moving) go through runLineCommand: under an
// object they act on a new line below it, and on a selected object they do nothing (objectBlocks/field.ts).
export const EDITOR_COMMANDS: EditorCommand[] = [
  command('sidebar.vault', () => false, 'app.sidebar-talks'),
  command('sidebar.outline', () => false, 'app.sidebar-outline'),
  command('sidebar.toggle', () => false, 'app.sidebar-toggle'),
  // A save's step goes with the user's change it was made for (extensions/savedTextAdoption.ts).
  command('undo', undoWithSave),
  command('redo', redoWithSave),
  command('go-to-line', gotoLine),
  command('new-slide', (view) => runActionBarEditing(view, 'new-slide')),
  surfaceCommand('new-section', 'editor.new-section'),
  surfaceCommand('new-subsection', 'editor.new-subsection'),
  command('bulleted-list', (view) => runActionBarEditing(view, 'bulleted-list')),
  command('numbered-list', (view) => runActionBarEditing(view, 'numbered-list')),
  command('move-up', consume((view) => runLineCommand(view, (target) => moveNode(target, 'up')))),
  command('move-down', consume((view) => runLineCommand(view, (target) => moveNode(target, 'down')))),
  command('promote', consume((view) => runLineCommand(view, (target) => reLevel(target, -1, false)))),
  command('demote', consume((view) => runLineCommand(view, (target) => reLevel(target, 1, false)))),
  command('promote-subtree', consume((view) => runLineCommand(view, (target) => reLevel(target, -1, true)))),
  command('demote-subtree', consume((view) => runLineCommand(view, (target) => reLevel(target, 1, true)))),
  command('heading-same', (view) => runLineCommand(view, (target) => setHeadingFromPrevious(target, 'same'))),
  command('heading-sub', (view) => runLineCommand(view, (target) => setHeadingFromPrevious(target, 'sub'))),
  command('jump-prev', (view) => jumpHeading(view, 'up')),
  command('jump-next', (view) => jumpHeading(view, 'down')),
  command('delete-slide', consume((view) => deleteSlideAtCursor(view))),
  command('object-edit', (view) => openSelectedObject(view)),
  command('object-raw', (view) => toggleRawObjectAtSelection(view)),
  command('object-finish', (view) => closeOpenObject(view)),
  command('object-leave', (view) => closeOpenObject(view)),
  command('object-expand', (view) => toggleExpandedObjectAtSelection(view)),
  command('object-discard', (view) => discardOpenObject(view)),
  command('object-delete', (view) => deleteSelectedObject(view)),
  command('delete-comment', consume((view) => deleteCommentAtCaret(view))),
  command('insert-notes', (view) => insertSpeakerNotes(view)),
  command('title-continue', (view) => enterFromHeading(view)),
  command('protected-line-continue', (view) => enterFromProtectedLine(view)),
  command('list-continue', (view) => continueList(view) || leaveQuotation(view)),
  command('quote-paragraph', (view) => newQuotationParagraph(view)),
  command('list-indent', (view) => runLineCommand(view, indentList)),
  command('list-outdent', (view) => runLineCommand(view, outdentList)),
  command('bold', toggleBold),
  command('italic', toggleItalic),
  command('inline-code', toggleInlineCode),
  command('highlight', toggleHighlight),
  command('strikethrough', toggleStrikethrough),
  command('underline', toggleUnderline),
  command('link', insertLink),
  surfaceCommand('view-slides', 'app.view-slides'),
  surfaceCommand('view-grid', 'app.view-grid'),
  surfaceCommand('view-plain', 'app.view-plain'),
  surfaceCommand('view-markdown', 'app.view-markdown'),
  surfaceCommand('previous-slide', 'app.previous-slide'),
  surfaceCommand('next-slide', 'app.next-slide'),
  surfaceCommand('check-for-updates', 'app.check-for-updates'),
  surfaceCommand('whats-new', 'app.whats-new'),
  surfaceCommand('research-panel', 'app.research-panel'),
  surfaceCommand('research-find', 'app.research-find'),
  surfaceCommand('pathways', 'app.pathways'),
  surfaceCommand('add-to-pathway', 'app.add-to-pathway'),
  surfaceCommand('present-from-here', 'app.present-current'),
  surfaceCommand('present-presenter', 'app.present'),
  surfaceCommand('present-pathway', 'app.present-pathway'),
  surfaceCommand('set-aside-slides', 'app.set-aside'),
  surfaceCommand('search-slides-grid', 'app.grid-search'),
  surfaceCommand('search-next', 'app.search-next'),
  surfaceCommand('search-previous', 'app.search-previous'),
  surfaceCommand('research-rename', 'research.rename'),
  surfaceCommand('research-change-kind', 'research.change-kind'),
  surfaceCommand('research-delete', 'research.delete'),
  surfaceCommand('research-move', 'research.move'),
  surfaceCommand('research-copy', 'research.copy'),
  surfaceCommand('research-insert-here', 'research.insert-here'),
  surfaceCommand('research-insert', 'research.insert'),
  surfaceCommand('research-make-slide', 'research.make-slide'),
  surfaceCommand('research-open', 'research.open'),
  surfaceCommand('research-previous', 'research.previous'),
  surfaceCommand('research-next', 'research.next'),
  surfaceCommand('research-scope', 'research.scope'),
  surfaceCommand('research-close', 'research.close'),
  surfaceCommand('research-copy-reference', 'research.copy-reference'),
  surfaceCommand('research-reveal', 'research.reveal'),
  surfaceCommand('research-source', 'research.source'),
  surfaceCommand('research-used-in', 'research.used-in'),
  surfaceCommand('research-scope-talk', 'research.scope-talk'),
  surfaceCommand('research-scope-research', 'research.scope-research'),
  surfaceCommand('research-scope-everything', 'research.scope-everything'),
  surfaceCommand('research-retry', 'research.retry'),
  surfaceCommand('find-talk', 'app.find-talk'),
  surfaceCommand('image', 'app.image-search'),
  surfaceCommand('app.find', 'app.find'),
  surfaceCommand('replace-in-talk', 'app.replace-in-talk'),
  surfaceCommand('talk-search-move-next', 'talk-search-move-next'),
  surfaceCommand('talk-search-move-previous', 'talk-search-move-previous'),
  surfaceCommand('talk-search-go', 'talk-search-go'),
  surfaceCommand('talk-search-go-previous', 'talk-search-go-previous'),
  surfaceCommand('talk-search-close', 'talk-search-close'),
  surfaceCommand('find-slides', 'app.find-slides'),
  surfaceCommand('find-icons', 'app.find-icons'),
  surfaceCommand('add-beside', 'slide-picker.add-beside'),
  surfaceCommand('vault-explorer.open-window', 'vault-explorer.open-window'),
  surfaceCommand('talk-beside', 'slide-picker.talk-beside'),
  surfaceCommand('close-beside', 'slide-picker.close-beside'),
  surfaceCommand('select-whole-section', 'slide-picker.select-whole-section')
]

export const NON_CONSUMING = new Set([
  'object-edit',
  'object-finish',
  'object-leave',
  'object-delete',
  'title-continue',
  'protected-line-continue',
  'list-continue',
  'quote-paragraph'
])

const GLYPH: Record<string, string> = {
  Mod: '⌘', Cmd: '⌘', Meta: '⌘', Ctrl: '⌃', Control: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: '↵', Backspace: '⌫',
  Delete: '⌦', Tab: 'Tab', Escape: 'Esc'
}

export function displayKeys(cmKey: string): string[] {
  return cmKey.split('-').map((part) => GLYPH[part] ?? (part.length === 1 ? part.toUpperCase() : part))
}
