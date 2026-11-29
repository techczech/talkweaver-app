// Where each command is offered (onboarding 0.38.1 ticket 02; lock decision 15). Data only: no
// registry import, so command-registry.ts can stamp each command's places beside its task group.
//
// A command declares one of three things:
//   - a list of places: Actions here (⌘K) and the status-bar chip offer it there;
//   - EVERYWHERE: offered at every place;
//   - NOT_BY_PLACE: never offered by place; reached through All commands… (⇧⌘P), its key, a menu
//     or its own window. Deck-wide commands (Present, Share, Pathways, Manage talks) are here at an
//     outline place (lock decision 11), and so is anything the drawn state 12 leaves out.
//
// The ORDER of this table is the order Actions here lists a place's commands in, inside each task
// group (groups follow TASK_GROUPS). The rows for a slide heading are the drawing's (state 12), in
// the drawing's order: 14 of them.
//
// Every command of the registry has a row here or takes its task group's default
// (GROUP_PLACE_DEFAULTS); keys inside a surface are never offered by place. scripts/test-places.mjs
// fails when a command has neither, or when a row names a command the registry does not have.

import { TABLE_COMMAND_IDS } from './objects/table-commands.ts'

export const PLACES = [
  'slide-heading',
  'talk-title',
  'layout-line',
  'slide-text',
  'list',
  'quotation',
  'metadata',
  'strip-slide',
  'talk',
  'vault'
] as const

export type Place = (typeof PLACES)[number]

/** The chip's words for each place (lock decision 15), capitalised as the drawing shows them. */
export const PLACE_LABELS: Readonly<Record<Place, string>> = {
  'slide-heading': 'On a slide heading',
  'talk-title': 'On the talk title',
  'layout-line': 'On a layout line',
  'slide-text': 'In slide text',
  list: 'In a list',
  quotation: 'In a quotation',
  metadata: 'In the metadata',
  'strip-slide': 'On a slide',
  talk: 'On a talk',
  vault: 'On a vault folder'
}

export const EVERYWHERE = 'everywhere' as const
export const NOT_BY_PLACE = 'not-by-place' as const

export type PlaceDeclaration = readonly Place[] | typeof EVERYWHERE | typeof NOT_BY_PLACE

const FORMAT: readonly Place[] = ['slide-text', 'list', 'quotation']
const SLIDE_WIDE: readonly Place[] = ['slide-heading', 'layout-line', 'slide-text', 'list', 'quotation', 'strip-slide']

/** Explicit declarations, in Actions-here order. */
export const COMMAND_PLACES: Readonly<Record<string, PlaceDeclaration>> = {
  // ── Outline editing ──
  'promote-heading': ['slide-heading', 'list'],
  'demote-heading': ['slide-heading', 'list'],
  'editor.move-up': ['slide-heading', 'list'],
  'editor.move-down': ['slide-heading', 'list'],
  'delete-slide': ['slide-heading', 'strip-slide'],
  'editor.heading-same': ['slide-heading', 'slide-text', 'list'],
  'editor.heading-sub': ['slide-heading', 'slide-text', 'list'],
  'editor.promote-subtree': ['list'],
  'editor.demote-subtree': ['list'],
  'new-slide': ['slide-text'],
  'new-section': NOT_BY_PLACE,
  'new-subsection': NOT_BY_PLACE,
  'make-section': NOT_BY_PLACE,
  'select-several-slides': NOT_BY_PLACE,
  'bulleted-list': ['slide-text', 'list'],
  'numbered-list': ['slide-text', 'list'],
  'format-bold': FORMAT,
  'format-italic': FORMAT,
  'format-underline': FORMAT,
  'format-strikethrough': FORMAT,
  'format-highlight': FORMAT,
  'format-inline-code': FORMAT,
  'format-link': FORMAT,
  'undo': NOT_BY_PLACE,
  'redo': NOT_BY_PLACE,
  'fold-all': NOT_BY_PLACE,
  'unfold-all': NOT_BY_PLACE,
  'outline-collapse-all': NOT_BY_PLACE,
  'outline-expand-all': NOT_BY_PLACE,
  // Not rows of the drawn place table (state 12): Actions here adds them on a slide itself (actions-here.ts MOVE_TO_PLACES).
  // The Video page's command is added to Actions here only when the selected slide has a file video.
  'video-marker-add': NOT_BY_PLACE,
  'move-slide-to': NOT_BY_PLACE,
  'move-section-to': NOT_BY_PLACE,
  'select-section': NOT_BY_PLACE,
  'clear-slide-selection': NOT_BY_PLACE,
  'add-to-pathway': NOT_BY_PLACE,
  'present-pathway': NOT_BY_PLACE,
  'set-aside-slides': NOT_BY_PLACE,
  'move-selected-slides-to': NOT_BY_PLACE,
  'search-slides-grid': NOT_BY_PLACE,
  'replace-in-talk': NOT_BY_PLACE,
  'talk-search-move-next': NOT_BY_PLACE,
  'talk-search-move-previous': NOT_BY_PLACE,
  'talk-search-go': NOT_BY_PLACE,
  'talk-search-go-previous': NOT_BY_PLACE,
  'talk-search-close': NOT_BY_PLACE,
  'find-slides': NOT_BY_PLACE,
  'find-icons': NOT_BY_PLACE,
  'go-to-line': NOT_BY_PLACE,
  'search-next': NOT_BY_PLACE,
  'search-previous': NOT_BY_PLACE,
  'editor.title-continue': NOT_BY_PLACE,
  'editor.protect-heading-delete': NOT_BY_PLACE,
  'editor.list-continue': NOT_BY_PLACE,
  'editor.quote-paragraph': NOT_BY_PLACE,
  'editor.list-indent': NOT_BY_PLACE,
  'editor.list-outdent': NOT_BY_PLACE,

  // ── Build a slide ──
  'layout': ['slide-heading', 'layout-line', 'strip-slide'],
  // Quote forms (ADR-0038): the seven "Quote form: …" commands are not a place's rows: the 14 rows of a slide heading
  // are the drawing's, and a place is read from one line, so it cannot say "only on a quote slide". actions-here.ts
  // adds them to the slide-wide places (SLIDE_MENU_PLACES and the strip) when ActionsContext.quoteSlide is true.
  'quote-form-auto': NOT_BY_PLACE,
  'quote-form-plain': NOT_BY_PLACE,
  'quote-form-tweet': NOT_BY_PLACE,
  'quote-form-video': NOT_BY_PLACE,
  'quote-form-book': NOT_BY_PLACE,
  'quote-form-paper': NOT_BY_PLACE,
  'quote-form-web': NOT_BY_PLACE,
  'edit-image': ['slide-text'],
  'image': ['slide-heading', 'slide-text', 'list'],
  'icon-picker': ['slide-heading', 'list'],
  'toggle-inspector': ['slide-heading', 'layout-line', 'strip-slide'],
  'insert-board-slide': ['slide-text'],
  'insert-object-table': ['slide-text'],
  // The table editor has its own context menu. Ordinary caret places do not identify a table cell.
  ...Object.fromEntries(TABLE_COMMAND_IDS.map(id => [id, NOT_BY_PLACE])),
  'insert-object-mindmap': ['slide-text'],
  'insert-object-chart': ['slide-text'],
  'insert-object-mermaid': ['slide-text'],
  'insert-object-diagram': ['slide-text'],
  'insert-object-svg': ['slide-text'],
  'insert-component-code': ['slide-text'],
  'insert-component-qr': ['slide-text'],
  'insert-component-action': ['slide-text'],
  'insert-component-embed': ['slide-text'],
  'insert-html-page': ['slide-text'],
  'capture-embed': ['slide-text'],
  'save-offline-page': ['slide-text'],
  'insert-component-auto-embed': ['slide-text'],
  'insert-component-countdown': ['slide-text'],
  'insert-component-notes': ['slide-text'],
  'app.inspector-slides': NOT_BY_PLACE,
  'app.inspector-steps': NOT_BY_PLACE,
  'editor.protected-line-continue': NOT_BY_PLACE,
  'editor.object-edit': NOT_BY_PLACE,
  'editor.object-delete': NOT_BY_PLACE,
  'editor.object-raw': NOT_BY_PLACE,
  'editor.object-finish': NOT_BY_PLACE,
  'editor.object-expand': NOT_BY_PLACE,
  'editor.object-discard': NOT_BY_PLACE,
  'editor.object-row-up': NOT_BY_PLACE,
  'editor.object-row-down': NOT_BY_PLACE,
  'editor.delete-comment': NOT_BY_PLACE,
  'editor.insert-notes': NOT_BY_PLACE,

  // ── Reuse slides ──
  'where-used': ['slide-heading', 'layout-line', 'strip-slide'],
  'tag-slide': ['slide-heading', 'strip-slide'],
  'search': ['slide-text'],
  'find-talk': NOT_BY_PLACE,
  'vault-gallery': NOT_BY_PLACE,
  'search-talks': NOT_BY_PLACE,
  'add-talk-beside': NOT_BY_PLACE,
  'talk-beside': NOT_BY_PLACE,
  'close-talk-beside': NOT_BY_PLACE,
  'select-whole-section': NOT_BY_PLACE,

  // ── See the talk ──
  'focus-slide': SLIDE_WIDE,
  'refresh': NOT_BY_PLACE,
  'view-panel-previews': NOT_BY_PLACE,
  'view-slide-tab-pages': NOT_BY_PLACE,
  'view-slide-tab-list': NOT_BY_PLACE,
  'view-panel-outline': NOT_BY_PLACE,
  'split-pasted-picture-row': NOT_BY_PLACE,
  'paste-picture': NOT_BY_PLACE,
  'duplicate-slide': NOT_BY_PLACE,
  'move-current-slide-up': NOT_BY_PLACE,
  'move-current-slide-down': NOT_BY_PLACE,
  'edit-speaker-notes': NOT_BY_PLACE,
  'view-slide-panel': NOT_BY_PLACE,
  'welcome-slide': NOT_BY_PLACE,
  'welcome-outline': NOT_BY_PLACE,
  'welcome-markdown': NOT_BY_PLACE,
  'view-slides': NOT_BY_PLACE,
  'previous-slide': NOT_BY_PLACE,
  'next-slide': NOT_BY_PLACE,
  'view-plain': NOT_BY_PLACE,
  'change-heading-level': NOT_BY_PLACE,
  'change-slide-layout': NOT_BY_PLACE,
  'view-markdown': NOT_BY_PLACE,
  'view-strip': NOT_BY_PLACE,
  'view-grid': NOT_BY_PLACE,
  'app.find': NOT_BY_PLACE,
  'app.sidebar-outline': NOT_BY_PLACE,
  'app.sidebar-toggle': NOT_BY_PLACE,
  'editor.jump-prev': NOT_BY_PLACE,
  'editor.jump-next': NOT_BY_PLACE,

  // ── Shape the talk ──
  'metadata': ['talk-title', 'metadata'],
  'abstract': ['talk-title', 'metadata'],
  'deck-design': ['talk-title', 'metadata'],
  'pathways': NOT_BY_PLACE,
  'plan-run': NOT_BY_PLACE,
  'research-panel': NOT_BY_PLACE,
  'research-find': NOT_BY_PLACE,
  'research-insert': NOT_BY_PLACE,
  'research-make-slide': NOT_BY_PLACE,
  'research-open': NOT_BY_PLACE,
  'research-previous': NOT_BY_PLACE,
  'research-next': NOT_BY_PLACE,
  'research-scope': NOT_BY_PLACE,
  'research-close': NOT_BY_PLACE,
  'research-copy-reference': NOT_BY_PLACE,
  'research-reveal': NOT_BY_PLACE,
  'research-source': NOT_BY_PLACE,
  'research-used-in': NOT_BY_PLACE,
  'research-scope-talk': NOT_BY_PLACE,
  'research-scope-research': NOT_BY_PLACE,
  'research-scope-everything': NOT_BY_PLACE,
  'research-rename': NOT_BY_PLACE,
  'research-change-kind': NOT_BY_PLACE,
  'research-delete': NOT_BY_PLACE,
  'research-move': NOT_BY_PLACE,
  'research-copy': NOT_BY_PLACE,
  'research-insert-here': NOT_BY_PLACE,
  'research-retry': NOT_BY_PLACE,
  'research-capture': NOT_BY_PLACE,
  'research-reveal-folder': NOT_BY_PLACE,
  'new-sketch': NOT_BY_PLACE,
  'scratchpad-panel': NOT_BY_PLACE,
  'scratchpad-dock': NOT_BY_PLACE,
  'scratchpad-float': NOT_BY_PLACE,
  'scratchpad-collapse': NOT_BY_PLACE,
  'scratchpad-add-slides': NOT_BY_PLACE,
  'scratchpad-keep': NOT_BY_PLACE,
  'scratchpad-reject': NOT_BY_PLACE,
  'scratchpad-move-back': NOT_BY_PLACE,
  'scratchpad-move-to-group': NOT_BY_PLACE,
  'scratchpad-new-group': NOT_BY_PLACE,
  'scratchpad-remove-missing': NOT_BY_PLACE,
  'scratchpad-insert-slide': NOT_BY_PLACE,
  'scratchpad-insert-visual': NOT_BY_PLACE,
  'scratchpad-compare': NOT_BY_PLACE,
  'scratchpad-change-place': NOT_BY_PLACE,
  'scratchpad-move-up': NOT_BY_PLACE,
  'scratchpad-move-down': NOT_BY_PLACE,
  'attach-prework': NOT_BY_PLACE,
  'attach-postwork': NOT_BY_PLACE,

  // ── Manage talks ── (rows of the Talks panel; deck-wide at an outline place, lock decision 11)
  'browser.open-talk': ['talk'],
  'open-in-new-window': ['talk', 'vault'],
  'browser.rename': ['talk'],
  'browser.move-talk': ['talk'],
  'browser.duplicate': ['talk'],
  'browser.delete-talk': ['talk'],
  'new-talk': ['vault'],
  'new-folder': ['vault'],
  'refresh-talks': ['vault'],
  'change-vault': ['vault'],
  'browser.fold-all': ['vault'],
  'browser.sort': ['vault'],
  'browser.filter': ['vault'],
  'browser.talk-view': ['vault'],
  'browser.talk-names': ['vault'],
  'browser.up-level': NOT_BY_PLACE,
  'new-window': NOT_BY_PLACE,
  'studio': NOT_BY_PLACE,
  'runs': NOT_BY_PLACE,
  'history': NOT_BY_PLACE,
  'importer': NOT_BY_PLACE,

  // ── Check and repair ──
  'layout-doctor': ['layout-line'],
  'normalize-triggers': ['layout-line'],
  'check-embeds': NOT_BY_PLACE,
  'ocr-index': NOT_BY_PLACE,
  'optimize-images': NOT_BY_PLACE,

  // ── Set up TalkWeaver ──
  'settings': NOT_BY_PLACE,
  'settings-setup-folder': NOT_BY_PLACE,
  'check-for-updates': NOT_BY_PLACE,
  'whats-new': NOT_BY_PLACE,
  // Onboarding ticket 07: the Guide opens from anywhere, so it is offered at no place in particular.
  'get-started-open-guide': NOT_BY_PLACE,
  // Onboarding ticket 12: bringing the example vault back is not tied to a place either.
  'get-started-show-example': NOT_BY_PLACE,
  'get-started-show-guide-button': NOT_BY_PLACE,
  'help': NOT_BY_PLACE,
  'app.command-palette': NOT_BY_PLACE,
  'app.context-menu': NOT_BY_PLACE
}

/**
 * Groups whose every command is declared at once. Present and Share are deck-wide (lock decision
 * 11); the commands that work inside the Pathways, Notes and script, Importer and Studio windows are
 * places inside those views, which ticket 02 leaves out. Any explicit row above wins over these.
 */
export const GROUP_PLACE_DEFAULTS: Readonly<Record<string, PlaceDeclaration>> = {
  Present: NOT_BY_PLACE,
  Share: NOT_BY_PLACE
}

/** Id prefixes whose commands work inside their own window; not offered by place (ticket 02 "Not here"). */
export const VIEW_PREFIXES: readonly string[] = ['pathway.', 'talktext.', 'importer.', 'studio.', 'tools-', 'tools.']

/**
 * The declaration a command carries: its own row, else its window's (prefix), else its task
 * group's default, else null (a gap the registry test reports). A key inside a surface is never
 * offered by place.
 */
export function placeDeclarationFor(id: string, taskGroup: string | null, surface: string | null): PlaceDeclaration | null {
  if (surface) return NOT_BY_PLACE
  const own = COMMAND_PLACES[id]
  if (own) return own
  if (VIEW_PREFIXES.some((prefix) => id.startsWith(prefix))) return NOT_BY_PLACE
  if (taskGroup && GROUP_PLACE_DEFAULTS[taskGroup]) return GROUP_PLACE_DEFAULTS[taskGroup]
  return null
}

/** Is a command with this declaration offered at this place? */
export function offeredAt(declaration: PlaceDeclaration | null, place: Place): boolean {
  if (declaration === EVERYWHERE) return true
  if (declaration === NOT_BY_PLACE || declaration === null) return false
  return declaration.includes(place)
}
