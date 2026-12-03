import { taskGroupFields, type TaskGroupFields } from './task-groups.ts'
import { TABLE_ACTIONS, TABLE_COMMAND_IDS } from './objects/table-commands.ts'

// 'slide-picker' is the ⌘S slide picker (SlideBrowser + its Find a talk box): its own surface with its own
// keys, so its S (select section) and the Talks panel's S (sort, 'browser' scope) are two surfaces'
// keys, never one keystroke claimed twice (talk search 08).
// 'tools' is the Tools window's own keymap beside Studio, History and the Importer (work-files ticket 30):
// Sessions, Published pages, Work files and the Run page. Each choice below has its reason in its row's
// explanation; the rule behind all of them is that a chord already held anywhere in the app, by a reserved
// chord (ADR-0011) or by the OS or Electron's default menu is not taken, even though the Tools window is a
// window of its own and would not clash in practice. ⌘⇧R belongs to Research; Force Reload is removed.
export const SHORTCUT_SCOPES = ['app', 'editor', 'browser', 'vault-explorer', 'slide-picker', 'image-drawer', 'layout-picker', 'inspector', 'presenter', 'picker', 'pathway', 'studio', 'talktext', 'importer', 'tools', 'research', 'talk-search'] as const
export type ShortcutScope = (typeof SHORTCUT_SCOPES)[number]

export interface ShortcutEntry extends TaskGroupFields {
  id: string
  keys: string
  codes: string[]
  unbound?: true
  scope: ShortcutScope
  label: string
  explanation: string
  group: string
}

type ShortcutRow = [string, string, string[], string, string, string, true?]

const entries = (scope: ShortcutScope, rows: ShortcutRow[]): ShortcutEntry[] =>
  rows.map(([id, keys, codes, label, explanation, group, unbound]) => ({
    id,
    keys,
    codes,
    scope,
    label,
    explanation,
    group,
    ...taskGroupFields(id),
    ...(unbound ? { unbound: true as const } : {})
  }))

export const SHORTCUT_REGISTRY: ShortcutEntry[] = [
  ...entries('app', TABLE_COMMAND_IDS.map(id => [
    id, '— · ⌘⇧P', [], TABLE_ACTIONS[id][0], 'Acts on the table or selected cell. No default key.', 'Slides', true,
  ])),
  // Picker repeat keys have their own scope; they never consume outline typing.
  ...entries('research', [
    ['research.insert', "\u21b5", ["Enter"], "Insert research at cursor", "Insert research at cursor in the research panel or quick picker.", 'Research'],
    ['research.make-slide', "\u2325\u21b5", ["Alt-Enter"], "Make slide from research", "Make slide from research in the research panel or quick picker.", 'Research'],
    ['research.open', "\u2318\u21b5", ["Mod-Enter"], "Open research item", "Read the selected research item in the main area.", 'Research'],
    ['research.previous', "\u2191", ["ArrowUp"], "Previous research item", "Previous research item in the research panel or quick picker.", 'Research'],
    ['research.next', "\u2193", ["ArrowDown"], "Next research item", "Next research item in the research panel or quick picker.", 'Research'],
    ['research.scope', "⌥Tab", ["Alt-Tab"], "Change research scope", "Option-Tab changes scope. Tab moves to the inspector buttons.", 'Research'],
    ['research.close', "Esc", ["Escape"], "Close research", "Close research in the research panel or quick picker.", 'Research'],
    ['research.copy-reference', "\u2014 \u00b7 \u2318\u21e7P", [], "Copy research reference", "Copy research reference in the research panel or quick picker.", 'Research', true],
    ['research.reveal', "\u2014 \u00b7 \u2318\u21e7P", [], "Reveal research item", "Reveal research item in the research panel or quick picker.", 'Research', true],
    ['research.source', "\u2014 \u00b7 \u2318\u21e7P", [], "Open research source", "Open research source in the research panel or quick picker.", 'Research', true],
    ['research.used-in', "\u2014 \u00b7 \u2318\u21e7P", [], "Jump to research use", "Jump to research use in the research panel or quick picker.", 'Research', true],
    ['research.scope-talk', "\u2014 \u00b7 \u2318\u21e7P", [], "Research scope: This talk", "Research scope: This talk in the research panel or quick picker.", 'Research', true],
    ['research.scope-research', "\u2014 \u00b7 \u2318\u21e7P", [], "Research scope: All research", "Research scope: All research in the research panel or quick picker.", 'Research', true],
    ['research.scope-everything', "\u2014 \u00b7 \u2318\u21e7P", [], "Research scope: Everything", "Research scope: Everything in the research panel or quick picker.", 'Research', true],
    ['research.rename', '— · ⌘⇧P', [], 'Rename research', 'Rename research for the selected item in Research.', 'Research', true],
    ['research.change-kind', '— · ⌘⇧P', [], 'Change research kind', 'Change research kind for the selected item in Research.', 'Research', true],
    ['research.delete', '— · ⌘⇧P', [], 'Delete research', 'Delete research for the selected item in Research.', 'Research', true],
    ['research.move', '— · ⌘⇧P', [], 'Move research to another talk', 'Move research to another talk for the selected item in Research.', 'Research', true],
    ['research.copy', '— · ⌘⇧P', [], 'Copy research to another talk', 'Copy research to another talk for the selected item in Research.', 'Research', true],
    ['research.insert-here', '— · ⌘⇧P', [], 'Insert research from another talk', 'Insert research from another talk for the selected item in Research.', 'Research', true],
    ['research.retry', "\u2014 \u00b7 \u2318\u21e7P", [], "Reload research", "Reload research in the research panel or quick picker.", 'Research', true],
  ]),
  ...entries('talk-search', [
    ['talk-search-move-next', '↓', ['ArrowDown'], 'Highlight the next search match', 'Highlight the next search match in the Find panel.', 'Find & insert'],
    ['talk-search-move-previous', '↑', ['ArrowUp'], 'Highlight the previous search match', 'Highlight the previous search match in the Find panel.', 'Find & insert'],
    ['talk-search-go', '↵', ['Enter'], 'Go to the highlighted search match', 'Go to the highlighted search match in the Find panel.', 'Find & insert'],
    ['talk-search-go-previous', '⇧↵', ['Shift-Enter'], 'Go to the previous search match', 'Go to the previous search match in the Find panel.', 'Find & insert'],
    ['talk-search-close', 'Esc', ['Escape'], 'Close in-talk search', 'Close in-talk search in the Find panel.', 'Find & insert'],
  ]),
  ...entries('app', [
    ['app.research-panel', '⌘⇧R', ['Mod-Shift-r'], 'Research', 'Opens or closes the docked research panel.', 'Research'],
    ['app.research-find', '⌘⌥R', ['Mod-Alt-r'], 'Find in research…', 'Opens the research quick picker. Option keeps the panel toggle on Command-Shift-R.', 'Research'],
    ['app.sidebar-talks', '⌘⇧T', ['Mod-Shift-t'], 'Search talks in Vault', 'Opens the Vault sidebar and moves focus to its search field.', 'Sidebar'],
    ['app.sidebar-outline', '⌘⇧O', ['Mod-Shift-o'], 'Open Slide outline search', 'Opens the slide outline sidebar and moves focus to its search field.', 'Sidebar'],
    ['app.sidebar-toggle', '⌘⇧[ / ⌘\\', ['Mod-Shift-[', 'Mod-\\'], 'Collapse or expand sidebar', 'Toggles the current sidebar without changing its selected mode.', 'Sidebar'],
    ['app.settings', '⌘,', ['Mod-,'], 'Settings', 'Opens or closes the application settings panel.', 'App'],
    ['app.slide-search', '⌘S', ['Mod-s'], 'Search slides across all talks', 'Opens the cross-talk slide browser for finding and inserting slides.', 'Find & insert'],
    ['app.find-talk', '⇧⌘S', ['Mod-Shift-s'], 'Find a talk', 'Opens the slide picker with the cursor in Find a talk, or moves it there when the picker is already open.', 'Find & insert'],
    ['app.context-menu', '⌘K', ['Mod-k'], 'Actions here', 'Opens Actions here: what you can do where the caret, the selected slide or the selected row is.', 'App'],
    ['app.layout-picker', '⌘L', ['Mod-l'], 'Layout picker: Open', 'Opens the layout picker in the Inspector column for the current slide; pressed again, it closes and puts the slide back.', 'Find & insert'],
    ['app.edit-image', '— · ⌘⇧P', [], 'Crop and mark up image', 'Opens the editor for the pooled image at the cursor. No default key; rebindable.', 'Find & insert', true],
    ['app.icon-picker', '⌘I', ['Mod-i'], 'Insert icon', 'Places an icon on the selected table cell, title, paragraph or list item.', 'Find & insert'],
    ['app.image-search', '⌘⇧I', ['Mod-Shift-i'], 'Find images', 'Opens or closes the image drawer beside the editor: screenshots, images from old PowerPoints and pictures from your talks.', 'Find & insert'],
    ['app.find-slides', '⌥⌘G', ['Mod-Alt-g'], 'Find slides in this talk', 'Opens Find in the sidebar to go to a slide in the current talk.', 'Find & insert'],
    ['app.find-icons', '⌘⌥⇧I', ['Mod-Alt-Shift-i'], 'Find icons', 'Opens Find in the sidebar to search for and insert an icon at the caret.', 'Find & insert'],
    ['app.set-aside', '⌘⌥S', ['Mod-Alt-s'], 'Set aside in Slide Scratchpad', 'Copies selected slides to the Slide Scratchpad before removing them from the talk. Undo restores the outline.', 'Slides'],
    ['app.grid-search', '⌘⌥F', ['Mod-Alt-f'], 'Search slides in the grid', 'Shows the grid and moves focus to its search box. The outline search and the grid search are one query.', 'Slides'],
    ['app.search-next', '⌘⌥J', ['Mod-Alt-j', 'Mod-g'], 'Next search result', 'Moves to the next match in the current talk, also with Command-G.', 'Slides'],
    ['app.search-previous', '⌘⌥⇧J', ['Mod-Alt-Shift-j', 'Mod-Shift-g'], 'Previous search result', 'Moves to the previous match in the current talk, also with Shift-Command-G.', 'Slides'],
    ['app.replace-in-talk', '—', [], 'Replace in this talk…', 'Shows the Replace controls for in-talk search.', 'Find & insert', true],
    ['app.find', '⌘F', ['Mod-f'], 'Find in this talk', 'Opens the matches in the current talk.', 'Find & insert'],
    ['app.where-used', '⌘⇧U', ['Mod-Shift-u'], 'Where used and versions', 'Shows where the current slide is reused and its available versions.', 'Slides'],
    ['app.slide-focus', '⌘⌥⇧F', ['Mod-Alt-Shift-f'], 'Focus current slide', 'Scopes editing and live preview to the current slide.', 'Slides'],
    ['app.command-palette', '⌘⇧P', ['Mod-Shift-p'], 'Command palette', 'Opens the searchable list of application commands.', 'App'],
    ['app.toggle-inspector', '⌘P', ['Mod-p'], 'Show or hide the sidebar', 'Shows or hides the right sidebar (Inspector, Strip, Guide, Research, Images), whichever tab is up.', 'View'],
    ['app.inspector-slides', '⌥↑ / ⌥↓', ['Alt-ArrowUp', 'Alt-ArrowDown'], 'Inspector previous or next slide', 'Moves the Inspector and editor cursor to the adjacent slide while focus is in the Inspector.', 'View'],
    ['app.inspector-steps', '⌥← / ⌥→', ['Alt-ArrowLeft', 'Alt-ArrowRight'], 'Inspector previous or next step', 'Steps reveal, focus, or carousel behaviour in the Inspector preview.', 'View'],
    ['app.new-window', '⌘N', ['Mod-n'], 'New window', 'Opens another TalkWeaver window.', 'App'],
    ['app.help', '⌘/ / ⌃/', ['Mod-/', 'Ctrl-/'], 'Keyboard shortcuts', 'Opens or closes the generated keyboard shortcut sheet.', 'App'],
    ['app.check-for-updates', '— · ⌘⇧P', [], 'Check for Updates', 'Reads talkweaver.app now and says whether a newer version exists. No default key; rebindable.', 'App', true],
    ['app.whats-new', '— · ⌘⇧P', [], 'What\u2019s new in TalkWeaver', 'Opens the notes for the version you are running in the right-hand column. No default key; rebindable.', 'App', true],
    ['app.view-slides', '⌘1', ['Mod-1'], 'Slide', 'Shows the current slide large, with its text below.', 'View'],
    ['app.view-grid', '⌘2', ['Mod-2'], 'Grid', 'Switches the workspace to the slide grid view.', 'View'],
    ['app.view-plain', '⌘3', ['Mod-3'], 'Outline', 'Shows the talk as a clean text outline.', 'View'],
    ['app.video-marker-add', '— · ⌘⇧P', [], 'Video: Add marker at current time', 'Adds a marker at the current video position. No default key; rebindable.', 'Slides', true],
    ['app.view-markdown', '⌘4', ['Mod-4'], 'Markdown', 'Shows the whole Markdown source.', 'View'],
    ['app.previous-slide', '⌘↑ / Page Up', ['Mod-ArrowUp', 'PageUp'], 'Previous slide', 'Goes to the previous slide in Slide view, including while editing Slide text.', 'View'],
    ['app.next-slide', '⌘↓ / Page Down', ['Mod-ArrowDown', 'PageDown'], 'Next slide', 'Goes to the next slide in Slide view, including while editing Slide text.', 'View'],
    ['app.present', 'F5', ['F5'], 'Presenter view from the start', 'Opens presenter and audience windows at the first slide.', 'Present'],
    ['app.present-current', '⇧F5', ['Shift-F5'], 'Presenter view from this slide', 'Opens presenter and audience windows at the selected slide.', 'Present'],
    ['app.add-to-pathway', '⌘⌥A', ['Mod-Alt-a'], 'Add to pathway…', 'Adds the selected grid slides to a chosen pathway in talk order.', 'Slides'],
    ['app.present-pathway', '⌘⌥↵', ['Mod-Alt-Enter'], 'Present this pathway', 'Presents the selected pathway from the docked main-window view.', 'Present'],
    ['app.pathways', '⌘⌥P', ['Mod-Alt-p'], 'Open Pathway view', 'Shows the talk grid and docked pathway list in the main window.', 'Present']
  ]),
  ...entries('editor', [
    ['editor.undo', '⌘Z', ['Mod-z'], 'Undo', 'Reverses the last outline editor change.', 'Editing'],
    ['editor.redo', '⇧⌘Z', ['Mod-Shift-z'], 'Redo', 'Reapplies the last outline editor change.', 'Editing'],
    ['editor.go-to-line', '—', [], 'Go to line', 'Jumps to a line number in the outline. No default key; rebindable.', 'Navigate', true],
    ['editor.new-slide', '⌃⌘N', ['Ctrl-Mod-n'], 'New slide', 'Inserts an empty slide after the current slide.', 'Headings'],
    ['editor.new-section', '⌃⌘S', ['Ctrl-Mod-s'], 'New section', 'Starts a section after this slide.', 'Headings'],
    ['editor.new-subsection', '⌃⇧⌘S', ['Ctrl-Mod-Shift-s'], 'New subsection', 'Starts a subsection inside the current section.', 'Headings'],
    ['editor.bulleted-list', '— · ⌘K', [], 'Bulleted list', 'Toggles bullets on the selected lines.', 'Lists', true],
    ['editor.numbered-list', '— · ⌘K', [], 'Numbered list', 'Toggles numbered items on the selected lines.', 'Lists', true],
    ['editor.move-up', '⌘⇧↑', ['Mod-Shift-ArrowUp'], 'Move slide or item up', 'Moves the current outline node before its previous sibling.', 'Reorder'],
    ['editor.move-down', '⌘⇧↓', ['Mod-Shift-ArrowDown'], 'Move slide or item down', 'Moves the current outline node after its next sibling.', 'Reorder'],
    ['editor.promote', '⌘⇧←', ['Mod-Shift-ArrowLeft'], 'One level up', 'Moves the current line one outline level towards the root.', 'Change level'],
    ['editor.demote', '⌘⇧→', ['Mod-Shift-ArrowRight'], 'One level down', 'Moves the current line one outline level deeper.', 'Change level'],
    ['editor.promote-subtree', '⌘⌥⇧←', ['Mod-Alt-Shift-ArrowLeft'], 'Promote line and subtree', 'Promotes the current line together with every descendant.', 'Change level'],
    ['editor.demote-subtree', '⌘⌥⇧→', ['Mod-Alt-Shift-ArrowRight'], 'Demote line and subtree', 'Demotes the current line together with every descendant.', 'Change level'],
    ['editor.heading-same', '⌘⌥↑', ['Mod-Alt-ArrowUp'], 'Make heading at same level', 'Turns the line into a heading matching the preceding heading level.', 'Headings'],
    ['editor.heading-sub', '⌘⌥↓', ['Mod-Alt-ArrowDown'], 'Make subheading', 'Turns the line into a heading one level below the preceding heading.', 'Headings'],
    ['editor.jump-prev', '⌘⌥←', ['Mod-Alt-ArrowLeft'], 'Previous heading', 'Moves the caret to the preceding slide heading.', 'Navigate'],
    ['editor.jump-next', '⌘⌥→', ['Mod-Alt-ArrowRight'], 'Next heading', 'Moves the caret to the following slide heading.', 'Navigate'],
    ['editor.delete-slide', '⌘⇧⌫', ['Mod-Shift-Backspace'], 'Delete current slide', 'Deletes the current heading, its body, and its protected trigger line.', 'Reorder'],
    ['editor.title-continue', '↵', ['Enter'], 'Enter from a title', 'In Slide text, moves from anywhere in the title to the body. In Outline and Markdown, opens a line above at the start of a title and moves into the body elsewhere.', 'Lists'],
    ['editor.protected-line-continue', '↵', ['Enter'], 'Enter from a protected line', 'Moves from a canonical Trigger line to its body, or from a block object token to its first list item, without splitting the structural line.', 'Objects'],
    ['editor.list-continue', '↵', ['Enter'], 'Continue list', 'Continues a list or exits it when the current item is empty.', 'Lists'],
    ['editor.quote-paragraph', '⇧↵', ['Shift-Enter'], 'New paragraph in a quotation', 'Shift-Enter: new paragraph in a quotation. Starts a new paragraph inside the quotation, with a bare marker line between the two.', 'Lists'],
    ['editor.list-indent', 'Tab', ['Tab'], 'Indent list item', 'Indents the current list item when the editor context permits it.', 'Lists'],
    ['editor.list-outdent', '⇧Tab', ['Shift-Tab'], 'Outdent list item', 'Outdents the current list item when the editor context permits it.', 'Lists'],
    ['editor.bold', '⌘B', ['Mod-b'], 'Bold selection', 'Wraps or unwraps the current selection in Markdown bold markers.', 'Format'],
    ['editor.italic', '— · ⌘K', [], 'Italic selection', 'Wraps or unwraps the selection in Markdown italic markers. Exceptional use — no default key; rebindable.', 'Format', true],
    ['editor.inline-code', '— · ⌘K', [], 'Inline code', 'Wraps or unwraps the selection in backticks.', 'Format', true],
    ['editor.highlight', '— · ⌘K', [], 'Highlight selection', 'Sweeps the warm yellow marker (==mark==) over the selection.', 'Format', true],
    ['editor.strikethrough', '— · ⌘K', [], 'Strikethrough selection', 'Draws a line through the selection (~~strike~~). Exceptional use — no default key; rebindable.', 'Format', true],
    ['editor.underline', '— · ⌘K', [], 'Underline selection', 'Underlines the selection in the accent colour (++underline++). Exceptional use — no default key; rebindable.', 'Format', true],
    ['editor.link', '⌥⌘K', ['Mod-Alt-k'], 'Insert link (clipboard-aware)', 'Wraps the selection as a Markdown link; a URL in the clipboard becomes the target. WriteFlex’s ⌘⇧K is not carried — the universal keymap reserves it.', 'Format'],
    ['editor.rollback-trigger', 'Esc', ['Escape'], 'Cancel trigger completion', 'Restores the exact text that preceded a provisional trigger completion.', 'Editing'],
    ['editor.protect-heading-delete', '⌘⌫ / ⌫', ['Mod-Backspace', 'Backspace'], 'Protect slide identity', 'Prevents partial deletion from corrupting a slide heading and trigger identity.', 'Editing'],
    ['editor.object-edit', '↵', ['Enter'], 'Edit object at caret', 'Opens the selected object block for in-place editing. In its Markdown editor, Enter continues lists.', 'Objects'],
    ['editor.object-delete', '⌫ / ⌦', ['Backspace', 'Delete'], 'Delete selected object', 'Deletes the selected object block whole (one Undo restores it). Next to an object, the first press selects it; a key never joins a line onto the object.', 'Objects'],
    ['editor.object-raw', '⇧⌘M', ['Shift-Mod-m'], 'Show markup on widget', 'Toggles the raw markup view on the object block at the caret.', 'Objects'],
    ['editor.object-finish', '⌘↵', ['Mod-Enter'], 'Finish object editing', 'Closes the open object source and returns to its rendered widget.', 'Objects'],
    ['editor.object-leave', 'Esc', ['Escape'], 'Commit and leave object editing', 'Commits the open object source and returns to its rendered widget.', 'Objects'],
    ['editor.object-expand', '—', [], 'Expand or collapse object card', 'Shows or hides the read-only preview of the object card at the caret. No default key; rebindable.', 'Objects', true],
    ['editor.object-discard', '—', [], 'Discard object edits', 'Closes the open object editor and writes nothing. No default key; rebindable.', 'Objects', true],
    ['editor.object-row-up', '⌃⌘↑', ['Ctrl-Mod-ArrowUp'], 'Move row up', 'In a chat, terminal or trace editor, moves the focused row up one place.', 'Objects'],
    ['editor.object-row-down', '⌃⌘↓', ['Ctrl-Mod-ArrowDown'], 'Move row down', 'In a chat, terminal or trace editor, moves the focused row down one place.', 'Objects'],
    ['editor.delete-comment', '—', [], 'Delete comment at caret', 'Deletes the whole HTML comment the caret is in, including one that shares its lines with text. Undo restores it.', 'Objects', true],
    ['editor.insert-notes', '—', [], 'Insert speaker notes', 'Adds a speaker-notes block at the end of the slide, or opens the slide’s existing notes.', 'Objects', true]
  ]),
  ...entries('vault-explorer', [
    ['vault-explorer.open-window', '⌘↵', ['Mod-Enter'], 'Open selected talk in a new window', 'Opens the selected talk or slide result in another window. If the talk is already open, its window comes to the front.', 'Vault Explorer']
  ]),
  ...entries('browser', [
    ['browser.move', '↑ ↓ ← →', ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'], 'Move selection', 'Moves keyboard focus through slide cards, strip items, or talk rows.', 'Navigation'],
    ['browser.open', '↵', ['Enter'], 'Open selected item', 'Opens or edits the selected slide, talk, folder, or viewer item.', 'Navigation'],
    ['browser.close', 'Esc', ['Escape'], 'Close or go back', 'Closes the active browser surface and restores its previous focus.', 'Navigation'],
    ['browser.insert', '⌘↵', ['Mod-Enter'], 'Insert selected slides', 'Inserts the selected browser slides at the editor caret.', 'Slides'],
    ['browser.toggle-selection', 'Space / X', ['Space', 'x'], 'Toggle selection', 'Adds or removes the active slide from the insertion selection.', 'Slides'],
    ['browser.preview', 'P', ['p'], 'Toggle preview', 'Shows or hides the active slide preview.', 'Slides'],
    ['browser.talk-view', 'V', ['v'], 'Switch talk view', 'Switches the Talks panel between Ledger and Shelf.', 'Talks panel'],
    ['browser.talk-names', 'N', ['n'], 'Titles or filenames', 'Switches the Talks panel between display titles and filenames.', 'Talks panel'],
    ['browser.filter', '/', ['/'], 'Focus filter', 'Moves focus to the Talks panel search box — from the list, or from anywhere outside the talk editor and text fields while the list is open.', 'Talks panel'],
    ['browser.sort', 'S', ['s'], 'Sort talks', 'Opens Talks sorting; number keys select a sort order.', 'Talks panel'],
    ['browser.open-talk', '⌘O', ['Mod-o'], 'Open talk or folder', 'Opens the focused talk, or goes into the focused folder, as ↵ does.', 'Talks panel'],
    ['browser.up-level', '⌘↑', ['Mod-ArrowUp'], 'Up one folder level', 'Goes back up one folder and focuses the folder just left.', 'Talks panel'],
    ['browser.fold-all', '⌘← / ⌘→', ['Mod-ArrowLeft', 'Mod-ArrowRight'], 'Collapse or expand all subfolders', 'Collapses or expands every subfolder of the folder being viewed.', 'Talks panel'],
    ['browser.rename', 'F2', ['F2'], 'Rename', 'Renames the focused talk or folder.', 'Talks panel'],
    ['browser.duplicate', '⌘D', ['Mod-d'], 'Duplicate talk', 'Duplicates the focused talk.', 'Talks panel'],
    ['browser.move-talk', 'M', ['m'], 'Move talk', 'Moves the focused talk into a folder.', 'Talks panel'],
    ['browser.delete-talk', '⌘⌫', ['Mod-Backspace'], 'Move talk to Bin', 'Moves the focused talk to the Bin after confirmation.', 'Talks panel']
  ]),
  // The ⌘S slide picker (SlideBrowser.tsx, browser-rail/FindTalk.tsx).
  ...entries('slide-picker', [
    ['slide-picker.move', '↑ ↓ ← →', ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'], 'Move through slides', 'Moves the focused card; with a talk beside the results, ← and → cross between the two sides.', 'Navigate'],
    ['slide-picker.extend', '⇧↑ ⇧↓ ⇧← ⇧→', ['Shift-ArrowUp', 'Shift-ArrowDown', 'Shift-ArrowLeft', 'Shift-ArrowRight'], 'Extend the selection', 'Moves the focused card and selects every card from the anchor to it.', 'Navigate'],
    ['slide-picker.view', '↵', ['Enter'], 'View and insert', 'Opens the focused slide in the insert viewer.', 'Navigate'],
    ['slide-picker.tab', 'Tab / ⇧Tab', ['Tab', 'Shift-Tab'], 'Move between controls', 'Moves focus through the picker’s controls; focus stays inside the picker.', 'Navigate'],
    ['slide-picker.close', 'Esc', ['Escape'], 'Close or go back', 'Closes the nearest thing first — a popover, the preview, versions, locations, the talk beside, the search words, the selection — and then the picker.', 'Navigate'],
    ['slide-picker.clear-scope', '⌫', ['Backspace'], 'Clear scope', 'Clears the rail’s scope, so the picker shows every talk again.', 'Navigate'],
    ['slide-picker.toggle-selection', 'X', ['x'], 'Select or deselect slide', 'Adds the focused slide to the selection, or takes it out.', 'Select & insert'],
    ['slide-picker.select-section', 'S', ['s'], 'Select section', 'Selects every slide in the focused slide’s section.', 'Select & insert'],
    ['slide-picker.insert', '⌘↵', ['Mod-Enter'], 'Insert selected slides', 'Inserts the selected slides at the editor caret.', 'Select & insert'],
    ['slide-picker.select-whole-section', '⇧⌘↵', ['Mod-Shift-Enter'], 'Select whole section', 'Selects the focused slide’s whole section — its heading slide and every slide under it, showing or not — as its heading’s Select section button does. Take single slides out with X or a click, then insert the selection with ⌘↵.', 'Select & insert'],
    ['slide-picker.tags', 'T', ['t'], 'Tag selected slides', 'Opens the tag picker for the selected slides.', 'Select & insert'],
    ['slide-picker.preview', 'Space / P', ['Space', 'p'], 'Preview', 'Shows or hides a large preview of the focused slide.', 'View'],
    ['slide-picker.versions', 'E', ['e'], 'Versions or locations', 'Opens the focused slide’s versions; on a stack of identical copies, where the copies live.', 'View'],
    ['slide-picker.near', 'U', ['u'], 'Uncollapse near-identical slides', 'Opens a stack of near-identical slides into its variants, or closes it again.', 'View'],
    ['slide-picker.density', '2–6', ['Digit2-Digit6'], 'Cards across', 'Sets how many cards the grid shows across.', 'View'],
    ['slide-picker.rail', 'I', ['i'], 'Show or hide the rail', 'Collapses or expands the rail with the talk and slide searches.', 'View'],
    ['slide-picker.talk-beside', 'O', ['o'], 'Show the result’s talk beside', 'Opens the focused result’s whole talk beside the results, scrolled to its section with the slide highlighted.', 'Talks'],
    ['slide-picker.close-beside', 'Esc', ['Escape'], 'Close the talk beside', 'Closes the talk beside the results; the results, their scroll position and the selection are unchanged.', 'Talks'],
    ['slide-picker.add-beside', '⌘↵', ['Mod-Enter'], 'Add the talk beside', 'In Find a talk, adds the highlighted talk as a further column (up to three) instead of replacing the scope.', 'Talks'],
    ['slide-picker.remove-chip', '⌫', ['Backspace'], 'Remove the last talk chip', 'In an empty Find a talk box, takes the last talk picked from it out of the scope.', 'Talks']
  ]),
  // The image drawer (ImageDrawer.tsx): docked beside the editor, so these keys act only while focus is inside it.
  ...entries('image-drawer', [
    ['image-drawer.move', '↑ ↓ ← →', ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'], 'Move through images', 'Moves the highlighted image: ↑ ↓ by a row, ← → by one image (in the search box, when the cursor is at the edge of the words).', 'Image drawer'],
    ['image-drawer.insert', '⌘↵', ['Mod-Enter'], 'Insert at caret', 'Copies the highlighted image into the vault and inserts it at the editor caret; the drawer stays open.', 'Image drawer'],
    ['image-drawer.choose-editable', '↵', ['Enter'], 'Editable slide', 'While the choice for an old slide shows: adds the slide after the current slide, built from its text and images, so it stays editable.', 'PowerPoint Imports'],
    ['image-drawer.choose-picture', 'P', ['p'], 'Picture of the slide', 'While the choice for an old slide shows: places the slide on the current slide as one image, at the caret.', 'PowerPoint Imports'],
    ['image-drawer.close', 'Esc', ['Escape'], 'Close the drawer', 'Closes the choice for an old slide first, inserting nothing; otherwise closes the image drawer and returns the cursor to the editor.', 'Image drawer']
  ]),
  ...entries('picker', [
    ['picker.navigate', '↑ ↓ ← →', ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'], 'Move through choices', 'Moves the active choice in command, icon, layout, tag, and search pickers.', 'Pickers'],
    ['picker.choose', '↵', ['Enter'], 'Choose', 'Confirms the active picker item or dialog action.', 'Pickers'],
    ['picker.close', 'Esc', ['Escape'], 'Close or go back', 'Returns to the preceding picker step, or closes the active picker or modal without applying a new choice.', 'Pickers'],
    ['picker.back', '⌫', ['Backspace'], 'Previous picker step', 'Returns from an empty chained options step to its entry list.', 'Pickers'],
    ['picker.digit', '1–9', ['Digit1-Digit9'], 'Choose numbered option', 'Immediately chooses the numbered value in a chained options step.', 'Pickers'],
    ['picker.toggle', 'Space', ['Space'], 'Toggle choice', 'Toggles selection of the active item in a multi-select picker.', 'Pickers']
  ]),
  // The docked layout picker (LayoutPickerColumn.tsx, ADR-0032): the keyboard map of the locked mockup.
  ...entries('layout-picker', [
    ['layout-picker.try', '↑ ↓', ['ArrowUp', 'ArrowDown'], 'Layout picker: Try next / Try previous', 'Moves between rows; the highlighted layout is tried on the slide preview and nothing is written.', 'Layout picker'],
    ['layout-picker.along', '← →', ['ArrowLeft', 'ArrowRight'], 'Layout picker: Move along row', 'Moves along a row of pictures or chips; on a purpose, → opens it and ← closes it.', 'Layout picker'],
    ['layout-picker.next-group', 'Tab', ['Tab'], 'Layout picker: Next group', 'Jumps to the next group: Recent, then Suggested, then All layouts.', 'Layout picker'],
    ['layout-picker.keep', '↵', ['Enter'], 'Layout picker: Keep layout', 'Keeps the highlighted layout: the trigger line changes and the column becomes the Inspector at that layout’s options. On a purpose, opens or closes it.', 'Layout picker'],
    ['layout-picker.keep-starter', '⌘↵', ['Mod-Enter'], 'Layout picker: Keep with starter text', 'Keeps the highlighted layout and, on a slide with only a heading, adds the layout’s starter text.', 'Layout picker'],
    ['layout-picker.put-back', 'Esc', ['Escape'], 'Layout picker: Put back', 'Puts the slide back exactly as it was and returns the column to the Inspector.', 'Layout picker']
  ]),
  // The Inspector's option pictures (InspectorOptionPictures.tsx, ADR-0032 §1/§7): their own keys, not the pickers'.
  ...entries('inspector', [
    ['inspector.option-pictures-move', '← →', ['ArrowLeft', 'ArrowRight'], 'Inspector: Move between option pictures', 'Moves between the pictures of one option group; focus stays inside the group.', 'Inspector'],
    ['inspector.option-pictures-choose', '↵ / Space', ['Enter', 'Space'], 'Inspector: Choose option picture', 'Writes the focused picture’s option to the slide’s trigger line; focus stays on the picture.', 'Inspector']
  ]),
  ...entries('presenter', [
    ['presenter.next', '→ Space ↓ PgDn ↵', ['ArrowRight', 'Space', 'ArrowDown', 'PageDown', 'Enter', 'MediaTrackNext'], 'Next', 'Advances through the current mode and then to the next presentation beat.', 'Navigation'],
    ['presenter.previous', '← ↑ PgUp Backspace', ['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace', 'MediaTrackPrevious'], 'Previous', 'Retreats through the current mode and then to the previous presentation beat.', 'Navigation'],
    ['presenter.first', 'Home', ['Home'], 'First slide', 'Moves to the first slide in the deck.', 'Navigation'],
    ['presenter.last', 'End', ['End'], 'Last slide', 'Moves to the last slide in the deck.', 'Navigation'],
    ['presenter.grid-child', '1–9', ['Digit1-Digit9'], 'Jump to grid child', 'Jumps directly to a numbered card on a grid slide.', 'Navigation'],
    ['presenter.skip', 'S', ['s'], 'Skip next slide', 'Marks the next slide skipped and advances beyond it.', 'Navigation'],
    ['presenter.return', 'B', ['b'], 'Return from jump', 'Returns to the slide from which an overview jump began.', 'Navigation'],
    ['presenter.overview', 'O', ['o'], 'Outline', 'Opens the searchable presenter outline.', 'Overview & timer'],
    ['presenter.look-ahead', '⇧O', ['Shift-o'], 'Look ahead', 'Browses the deck privately while the audience stays on the slide it is seeing.', 'Overview & timer'],
    ['presenter.timer', 'P', ['p'], 'Start or pause timer', 'Starts, pauses, or resumes the presentation timer.', 'Overview & timer'],
    ['presenter.duration', 'T', ['t'], 'Set duration', 'Opens the talk-duration and reminder controls.', 'Overview & timer'],
    // Recording (src/preload/present-rec-ui.ts; present in the presenter window TalkWeaver opens).
    ['presenter.record', '⇧R', ['Shift-r'], 'Start, or stop and save, recording', 'Starts recording the talk; while recording or paused, stops and saves it.', 'Recording'],
    ['presenter.record-flag', '⇧M', ['Shift-m'], 'Mark a mistake', 'Flags this point in the recording without stopping.', 'Recording'],
    ['presenter.record-pause', '⇧P', ['Shift-p'], 'Pause or resume recording', 'Pauses the recording, or resumes a paused one.', 'Recording'],
    ['presenter.save-run-as', 'L', ['l'], 'Save run as…', 'Opens the run-kind picker (Delivery, Rehearsal, Recording) to save or relabel this Run in the Runs view.', 'Recording'],
    ['presenter.save-run', '↵', ['Enter'], 'Save this run as a delivery', 'While the save offer shows at the last slide, saves the Run as a delivery in the Runs view.', 'Recording'],
    ['presenter.reveal', 'R', ['r'], 'Reveal mode', 'Toggles progressive content reveal mode.', 'Modes & display'],
    ['presenter.focus', 'F', ['f'], 'Spotlight', 'Toggles spotlight for stepping through slide elements.', 'Modes & display'],
    ['presenter.rebind', '⌘⇧,', ['Mod-Shift-,'], 'Rebind the highlighted command', 'With a command selected in the palette, records a new shortcut.', 'Help'],
    ['presenter.pointer', 'I', ['i'], 'Pointer', 'Points at the current slide on the audience and venue screens.', 'Modes & display'],
    // The Pen (0.38 ticket 08; ADR-0037): live ink on the current slide or zoomed image, kept per slide until cleared.
    ['presenter.pen', 'D', ['d'], 'Pen', 'Draws freehand, arrows and rectangles on the current slide on the audience and venue screens.', 'Modes & display'],
    ['presenter.pen-tool', 'W / ⇧W', ['w', 'Shift-w'], 'Next or previous pen tool', 'While the pen is on, steps Freehand, Arrow and Rectangle; ⇧W steps back.', 'Modes & display'],
    ['presenter.ink-undo', '⌘Z', ['Mod-z'], 'Undo last stroke', 'While the pen is on, removes the last stroke or shape on this slide (the board panel keeps ⌘Z while it shows).', 'Modes & display'],
    ['presenter.ink-clear', 'X', ['x'], 'Clear drawing on this slide', 'Removes every stroke and shape on this slide, or on the zoomed image while it is zoomed.', 'Modes & display'],
    ['presenter.ink-clear-all', '⇧X', ['Shift-x'], 'Clear all drawings', 'Removes every drawing in the talk, on every slide and zoomed image.', 'Modes & display'],
    ['presenter.highlight', 'H', ['h'], 'Highlight', 'Arms or disarms text highlight authoring in the presenter preview.', 'Modes & display'],
    ['presenter.preview-size', '[ / ]', ['BracketLeft', 'BracketRight'], 'Resize previews', 'Cycles the size of presenter preview panes.', 'Modes & display'],
    ['presenter.notes-scroll', 'J / ⇧J', ['j', 'Shift-j'], 'Scroll notes forward or back', 'Steps the speaker notes: a paragraph in the camera column, the visible lines less one elsewhere. Also works while automatic scroll runs.', 'Modes & display'],
    ['presenter.media', 'M', ['m'], 'Play audience media', 'Plays or pauses media on the audience display.', 'Modes & display'],
    ['presenter.gallery', 'Z', ['z'], 'Gallery or lightbox', 'Opens or closes the current slide image and video gallery.', 'Modes & display'],
    // Z is the slide's zoom: the picture where there is one (presenter.gallery, checked first), else the embedded page.
    ['presenter.embed-fullscreen', 'Z', ['z'], 'Embedded page: full screen', 'Covers the whole slide with its embedded page on both screens, or puts the slide back. Z does this on a slide with a page and no picture.', 'Modes & display'],
    ['presenter.video-fullscreen', 'V', ['v'], 'Video: Fullscreen', 'Enlarges the current slide video to the stage and asks for full screen (on the audience display when presenting).', 'Modes & display'],
    ['presenter.video-restart', '0', ['0'], 'Back to start of video', 'Seeks to the start of the current video.', 'Modes & display'],
    ['presenter.video-back', ',', [','], 'Skip video back 5 seconds', 'Seeks five seconds back in the current video.', 'Modes & display'],
    ['presenter.video-forward', '.', ['.'], 'Skip video forward 5 seconds', 'Seeks five seconds forward in the current video.', 'Modes & display'],
    ['presenter.video-marker', '1–9', ['Digit1-Digit9'], 'Video: Jump to marker', 'Jumps the current slide’s video to its numbered marker.', 'Modes & display'],
    ['presenter.video-marker-next', '—', [], 'Video: Next marker', 'Jumps the current slide’s video to the next marker.', 'Modes & display', true],
    ['presenter.video-marker-previous', '—', [], 'Video: Previous marker', 'Jumps the current slide’s video to the start of this part, or to the marker before it.', 'Modes & display', true],
    ['presenter.embed', 'E', ['e'], 'Interact with embed', 'Enters or exits interaction with the current embedded page.', 'Modes & display'],
    ['presenter.font-larger', '+', ['+'], 'Increase text size', 'Increases the shared deck font size.', 'Modes & display'],
    ['presenter.font-smaller', '−', ['-'], 'Decrease text size', 'Decreases the shared deck font size.', 'Modes & display'],
    ['presenter.audience', 'F5', ['F5'], 'Open audience window', 'Opens the chromeless audience window on another display.', 'Audience'],
    ['presenter.live', 'G', ['g'], 'Go or end live', 'Starts or ends the live audience-follow session.', 'Audience'],
    ['presenter.poll-primary', 'Q', ['q'], 'Open or close current poll', 'Opens an armed poll or closes the poll currently collecting responses.', 'Audience'],
    ['presenter.poll-reveal', '⇧ Q', ['Shift-q'], 'Reveal held poll results', 'Reveals a held poll’s current results to the audience.', 'Audience'],
    ['presenter.questions', 'A', ['a'], 'Open the questions tray', 'Opens the drawer of questions from the audience over the Next and Then previews; A or Esc closes it.', 'Audience'],
    ['presenter.poll-compose', 'K', ['k'], 'Compose a Quick poll', 'Opens the live Quick-poll composer.', 'Audience'],
    ['presenter.instant-compose', '⌥⌘I', ['Mod-Alt-i'], 'Compose an instant slide', 'Opens the instant-slide composer.', 'Audience'],
    ['presenter.instant-paste', '⌘V', ['Mod-v'], 'Preview clipboard as an instant slide', 'Shows a preview of the clipboard content.', 'Audience'],
    ['presenter.instant-return', '→', ['ArrowRight'], 'Back to slide while instant slide is shown', 'Clears the instant slide and returns to the slide left.', 'Audience'],
    ['presenter.talk-qr', 'U', ['u'], "Show the talk's QR code", 'Shows the live audience link, or the published handout link, as a full-screen QR code from any slide; U or Esc returns to the slide.', 'Audience'],
    // The board panel (feedback-boards ticket 05): its keys act only while focus is in the panel, except
    // ⌘Z, which undoes the board's last change while the panel shows (compiler/assets/runtime/board-panel.js).
    ['presenter.board-pick', '⌥↵', ['Alt-Enter'], 'Pick up or drop a board card', 'In the board panel: picks up the focused card or group; on another card or group it merges them, on a column name it moves it there. Esc puts it down.', 'Board'],
    ['presenter.board-undo', '⌘Z', ['Mod-z'], 'Undo the last board change', 'While the board panel shows: undoes the last merge, move, hide, freeze or big-screen change where one step can.', 'Board'],
    // Editor (src/preload/present-edit-bridge.ts for ⌘E; src/main/deck-window-keys.ts for ⌘R and ⇧F5).
    ['presenter.edit', '⌘E', ['Mod-e'], 'Edit this slide in TalkWeaver', 'Returns from a deck window to this slide in the TalkWeaver editor.', 'Editor'],
    ['presenter.refresh', '⌘R / ⇧F5', ['Mod-r', 'Shift-F5'], 'Refresh with latest edits', 'Refreshes a deck window with the latest edits while retaining position.', 'Editor'],
    ['presenter.command-palette', '⌘⇧P', ['Mod-Shift-p'], 'Command palette', 'Opens the list of every presenter command, with its key.', 'Help'],
    ['presenter.help', '?', ['?'], 'Show shortcuts', 'Shows or hides this generated shortcut sheet.', 'Help'],
    // The Guide's Present chapter column (src/preload/present-guide.ts): the button in the bottom bar, the palette entry "Guide: Present chapter" and C toggle it. 0.38.2 release notes: "opens with the top-bar chip or C".
    ['presenter.guide', 'C', ['c'], 'Guide', 'Shows or hides the Guide column with the Present chapter, while the Guide button is on in TalkWeaver.', 'Help'],
    ['presenter.close', 'Esc', ['Escape'], 'Close overlay or mode', 'Closes the most local overlay, interaction, or active presentation mode.', 'Help']
  ]),
  ...entries('pathway', [
    ['pathway.move-item', '⌘↑ / ⌘↓', ['Mod-ArrowUp', 'Mod-ArrowDown'], 'Move pathway slide', 'Moves the focused ticked slide within pathway order without changing the outline.', 'Reorder'],
  ]),
  ...entries('studio', [
    ['studio.sidebar-toggle', '⌘\\', ['Mod-\\'], 'Collapse or expand recordings', 'Toggles the recordings sidebar so the player can use the full width.', 'View'],
    // The recording panel of a Run with its picture (slice 3a); outside a text field. I and O are the usual in and out points.
    ['studio.trim-start', 'I', ['i'], 'Trim start here', 'Starts the video at the playhead. The recording itself is not changed.', 'Recording'],
    ['studio.trim-end', 'O', ['o'], 'Trim end here', 'Ends the video at the playhead. The recording itself is not changed.', 'Recording'],
    ['studio.trim-undo', '⌘Z', ['Mod-z'], 'Undo a trim or edit', 'Takes back the last trim or edit, also after the Run was reopened.', 'Recording'],
    ['studio.trim-redo', '⇧⌘Z', ['Mod-Shift-z'], 'Redo a trim or edit', 'Puts back the trim or edit you last undid.', 'Recording'],
    // The recording editor (slice 3); outside a text field, like the trim keys. Arrows move by word there,
    // where Studio's own player uses them for slides; ⇧ extends, as in the macOS text system.
    ['studio.editor-play', 'Space', ['Space'], 'Play or pause the video', 'In the video editor: plays the selected words, or plays and pauses from the playhead.', 'Recording'],
    ['studio.editor-cut', '⌫ / ⌦', ['Backspace', 'Delete'], 'Cut the selected words', 'In the video editor: leaves the selected words out of the video. The recording itself is not changed.', 'Recording'],
    ['studio.editor-previous-word', '←', ['ArrowLeft'], 'Previous word', 'In the video editor: selects the word before.', 'Recording'],
    ['studio.editor-next-word', '→', ['ArrowRight'], 'Next word', 'In the video editor: selects the word after.', 'Recording'],
    ['studio.editor-extend-previous', '⇧←', ['Shift-ArrowLeft'], 'Extend the selection back', 'In the video editor: adds the word before to the selection.', 'Recording'],
    ['studio.editor-extend-next', '⇧→', ['Shift-ArrowRight'], 'Extend the selection on', 'In the video editor: adds the word after to the selection.', 'Recording']
  ]),
  ...entries('talktext', [
    ['talktext.notes', 'N', ['n'], 'Notes mode', 'Shows the agent-written Notes document and its part review controls.', 'View'],
    ['talktext.script', 'S', ['s'], 'Script mode', 'Shows the slide-aligned transcript.', 'View'],
    ['talktext.rewrite', 'R', ['r'], 'Open rewrite', 'Opens the agent rewrite handoff for the current recording.', 'Notes'],
    ['talktext.show-slide', '1–9', ['Digit1-Digit9'], 'Show slide', 'Shows a numbered slide in the Notes preview.', 'Slides'],
    ['talktext.previous-slide', '[', ['BracketLeft'], 'Previous slide', 'Shows the previous slide in the Notes preview.', 'Slides'],
    ['talktext.next-slide', ']', ['BracketRight'], 'Next slide', 'Shows the next slide in the Notes preview.', 'Slides'],
    ['talktext.copy', 'C', ['c'], 'Copy', 'Copies the current Notes or Script export using the selected options.', 'Export'],
    ['talktext.help', '?', ['?'], 'Keyboard cheat-sheet', 'Opens the Manage notes keyboard shortcut sheet.', 'Help'],
    ['talktext.close', 'Esc', ['Escape'], 'Close overlay or screen', 'Closes the most local overlay, then Manage notes.', 'Help']
  ]),
  ...entries('tools', [
    ['tools.view-sessions', '⌘4', ['Mod-4'], 'Runs', 'Shows the Runs view (the old Sessions view, now with History in it; the shortcut keeps its id so a changed key stays changed). ⌘1 to ⌘3 stay Studio, History and the Importer, so the three views of this build take the next three numbers, in rail order. The numbers belong to this window, as ⌘1 to ⌘3 already are (⌘4 is Grid in the editor, a different window).', 'Views'],
    ['tools.view-published', '⌘5', ['Mod-5'], 'Published pages', 'Shows the Published pages view (⌘4 to ⌘6 follow ⌘1 to ⌘3, which Studio, History and the Importer hold).', 'Views'],
    ['tools.view-workfiles', '⌘6', ['Mod-6'], 'Work files', 'Shows the Work files view (⌘4 to ⌘6 follow ⌘1 to ⌘3, which Studio, History and the Importer hold).', 'Views'],
    ['tools.plan-run', '⌘⌥N', ['Mod-Alt-n'], 'Plan a Run', 'Opens the plan sheet. N for new, with ⌥ because ⌘N is New window.', 'Plan'],
    ['tools.edit-plan', '⌘⌥E', ['Mod-Alt-e'], 'Edit plan', 'Edits the plan of the Run on show. E for edit, with ⌥ because ⌘E is Edit in the presenter.', 'Plan'],
    ['tools.plan-like-this', '⌘⇧D', ['Mod-Shift-d'], 'Plan the next Run like this', 'Opens the plan sheet filled in from the Run on show. D for duplicate, with ⇧ because ⌘D is Duplicate talk and ⌘⌥D is the macOS Dock shortcut.', 'Plan'],
    ['tools.publish', '⌘⌥U', ['Mod-Alt-u'], 'Publish for this run', 'Publishes the Run on show (U for upload). ⌘⇧P is the command palette, so Publish takes ⌥ and a letter nothing else holds.', 'Publish'],
    ['tools.go-live', '⌘⌥L', ['Mod-Alt-l'], 'Go live', 'Starts the Run on show live. L for live, with ⌥ to keep ⌘L for the layout picker.', 'Publish'],
    ['tools.open-run', '⌘⌥O', ['Mod-Alt-o'], 'Open run', 'Opens the Run of the selected page in Published pages. O for open, with ⌥ because ⌘O is Open talk in the Talks panel and ⌘⇧R opens Research.', 'Views'],
    ['tools.copy-link', '⌘⇧C', ['Mod-Shift-c'], 'Copy link', 'Copies the link of the Run on show, the one its Published step shows with the QR code. C for copy; nothing else holds ⌘⇧C.', 'Publish'],
    ['tools.copy-invitation', '⌘⌥C', ['Mod-Alt-c'], 'Copy invitation text', 'Copies the invitation text of the Run on show (C for copy, ⌥ to tell it from Copy link).', 'Publish'],
    ['tools.new-work-file', '⌘⇧N', ['Mod-Shift-n'], 'New work file', 'Starts a new work file in the Work files view. N for new; ⇧ because ⌘N is New window and ⌘⌥N is Plan a Run.', 'Work files']
  ]),
  ...entries('importer', [
    ['importer.move', 'J / K', ['j', 'k'], 'Previous or next slide', 'Moves through the visible slide queue in the Inspection Bench.', 'Navigation'],
    ['importer.flagged', 'F', ['f'], 'Toggle flagged slides', 'Switches between all slides and slides needing review.', 'Navigation'],
    ['importer.search', '⌘F', ['Mod-f'], 'Search imported slides', 'Moves focus to the imported-slide search field.', 'Navigation'],
    ['importer.apply', '⌘↵', ['Mod-Enter'], 'Apply slide changes', 'Writes the current inspected slide override and regenerates the Outline.', 'Editing'],
    ['importer.reset', '⌥R', ['Alt-r'], 'Reset slide', 'Removes manual overrides from the current slide and restores the deterministic decision.', 'Editing'],
    ['importer.views', '⌘1 / ⌘2 / ⌘3', ['Mod-1', 'Mod-2', 'Mod-3'], 'Switch Tools view', 'Moves between Studio, History and Importer without opening another window.', 'View'],
    ['importer.help', '?', ['?'], 'Keyboard cheat-sheet', 'Opens the Importer lifecycle and shortcut sheet.', 'Help'],
    ['importer.close', 'Esc', ['Escape'], 'Close overlay or Importer', 'Closes the help sheet first, then the Importer window.', 'Help']
  ])
]

export function shortcutsForScope(scope: ShortcutScope): ShortcutEntry[] {
  return SHORTCUT_REGISTRY.filter((entry) => entry.scope === scope)
}

export function shortcutById(id: string): ShortcutEntry {
  const entry = SHORTCUT_REGISTRY.find((candidate) => candidate.id === id)
  if (!entry) throw new Error(`Unknown shortcut registry id: ${id}`)
  return entry
}

function normalisedEventKey(event: KeyboardEvent): string {
  const key = event.key
  if (key === ' ') return 'Space'
  return key.length === 1 ? key.toLowerCase() : key
}

function eventMatchesCode(event: KeyboardEvent, code: string): boolean {
  const parts = code.split('-')
  const base = parts.at(-1) ?? ''
  const modifiers = new Set(parts.slice(0, -1))
  const mod = modifiers.has('Mod')
  const ctrl = modifiers.has('Ctrl')
  const shift = modifiers.has('Shift')
  const alt = modifiers.has('Alt')
  if (mod ? !(event.metaKey || event.ctrlKey) : event.metaKey) return false
  if (!mod && event.ctrlKey !== ctrl) return false
  if (mod && ctrl && !(event.metaKey && event.ctrlKey)) return false
  if (event.shiftKey !== shift || event.altKey !== alt) return false
  return normalisedEventKey(event) === (base.length === 1 ? base.toLowerCase() : base)
}

/**
 * Match a DOM-owned control against the registry's CodeMirror-style binding. An explicit override
 * replaces the defaults, which lets widgets honour the same live keymap as the editor.
 */
export function shortcutEventMatches(
  event: KeyboardEvent,
  shortcutId: string,
  override?: string
): boolean {
  const codes = override ? [override] : shortcutById(shortcutId).codes
  return codes.some((code) => eventMatchesCode(event, code))
}
