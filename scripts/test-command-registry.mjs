import { functionBody, readMainSource } from './lib/read-source.mjs'
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const {
  COMMAND_REGISTRY,
  commandShortcutLabel,
  menuCommands,
  objectPaletteCommands,
  componentInsertCommands,
  paletteCommands,
  toolbarCommands,
  toolsWindowCommands,
  listedPaletteCommands,
  TOOLS_RUN_COMMAND_IDS,
} = await import(
  new URL('../src/shared/command-registry.ts', import.meta.url)
)
const { LAYOUTS, componentInsertEntries, isPickerEligible } = await import(
  new URL('../src/shared/layout-registry/entries.ts', import.meta.url)
)
const { SHORTCUT_REGISTRY } = await import(
  new URL('../src/shared/shortcut-registry.ts', import.meta.url)
)

const tableObject = LAYOUTS.find((entry) => entry.name === 'table')
assert(tableObject?.object, 'the constructed-entry tests need the registered table object')
const futureObject = {
  ...tableObject,
  name: 'future-object',
  label: 'Future object',
  trigger: '{future-object}',
  aliases: [],
  triggerWords: ['future-object'],
  sample: '### Future object\n{future-object}\n\n- Value',
}

assert.equal(COMMAND_REGISTRY.find(command => command.id === 'view-panel-outline').label, 'Show slides as a list')

assert.equal(COMMAND_REGISTRY.find(command => command.id === 'layout').label, 'Design…')
assert.equal(COMMAND_REGISTRY.find(command => command.id === 'change-slide-layout').label, "Change this slide's design…")

const ids = new Set()
for (const command of COMMAND_REGISTRY) {
  assert(command.id?.trim(), 'command id is required')
  assert(!ids.has(command.id), `duplicate command id: ${command.id}`)
  ids.add(command.id)
  assert(command.label?.trim(), `${command.id}: label is required`)
  assert(command.scope?.trim(), `${command.id}: scope is required`)
  assert(command.handlerId?.trim(), `${command.id}: renderer handler id is required`)
  assert.equal(typeof command.palette.visible, 'boolean', `${command.id}: palette visibility is required`)
  assert(Array.isArray(command.palette.keywords), `${command.id}: palette keywords are required`)
  assert(command.menu === null || (command.menu.path.length > 0 && Number.isFinite(command.menu.order)), `${command.id}: invalid menu placement`)
  assert(command.toolbar === undefined || (
    ['insert', 'deck', 'tools', 'present'].includes(command.toolbar.menu) &&
    Number.isFinite(command.toolbar.order) &&
    command.toolbar.icon?.trim()
  ), `${command.id}: invalid toolbar placement`)
}

const shortcutIds = new Set(SHORTCUT_REGISTRY.map((entry) => entry.id))
for (const command of COMMAND_REGISTRY) {
  if (command.shortcutId) assert(shortcutIds.has(command.shortcutId), `${command.id}: unknown shortcutId ${command.shortcutId}`)
}
for (const shortcut of SHORTCUT_REGISTRY) {
  assert(COMMAND_REGISTRY.some((command) => command.shortcutId === shortcut.id), `shortcut action has no command: ${shortcut.id}`)
}

const { TABLE_COMMAND_IDS } = await import('../src/shared/objects/table-commands.ts')
const expectedPaletteIds = [
  'video-marker-add',
  'research-panel', 'research-find', 'research-rename', 'research-change-kind', 'research-delete', 'research-move', 'research-copy', 'research-insert-here', 'research-insert', 'research-make-slide', 'research-open', 'research-previous', 'research-next', 'research-scope', 'research-close', 'research-copy-reference', 'research-reveal', 'research-source', 'research-used-in', 'research-scope-talk', 'research-scope-research', 'research-scope-everything', 'research-retry',
  'refresh', 'optimize-images', 'ocr-index', 'check-embeds', 'layout-doctor', 'research-capture', 'research-reveal-folder', 'new-sketch', 'scratchpad-panel', 'scratchpad-dock', 'scratchpad-float', 'scratchpad-collapse', 'scratchpad-add-slides', 'scratchpad-keep', 'scratchpad-reject', 'scratchpad-move-back', 'scratchpad-move-to-group', 'scratchpad-new-group', 'scratchpad-remove-missing', 'scratchpad-insert-slide', 'scratchpad-insert-visual', 'scratchpad-compare', 'scratchpad-change-place', 'scratchpad-move-up', 'scratchpad-move-down', 'where-used', 'focus-slide',
  'toggle-inspector', 'studio', 'runs', 'history', 'importer', 'attach-prework', 'attach-postwork', 'pathways', 'add-to-pathway', 'present-pathway', 'new-window', 'open-in-new-window', 'new-talk', 'new-folder',
  'refresh-talks', 'change-vault', 'vault-gallery', 'search-talks',
  'find-talk', 'add-talk-beside', 'talk-beside', 'close-talk-beside', 'select-whole-section',
  'present-from-here', 'present-presenter', 'present-slide-window', 'present-window',
  'plan-run', 'present-audience', 'handout', 'build', 'publish-handout', 'share-for-comments', 'copy-handout-link', 'copy-venue-screen-link', 'layout',
  'quote-form-auto', 'quote-form-plain', 'quote-form-tweet', 'quote-form-video', 'quote-form-book', 'quote-form-paper', 'quote-form-web',
  'image', 'app.find', 'replace-in-talk', 'talk-search-move-next', 'talk-search-move-previous', 'talk-search-go',
  'talk-search-go-previous', 'talk-search-close', 'find-slides', 'find-icons', 'search', 'insert-board-slide', 'edit-image',
  ...TABLE_COMMAND_IDS, 'icon-picker', 'insert-object-table', 'insert-object-mindmap',
  'insert-object-chart', 'insert-object-mermaid', 'insert-object-diagram', 'insert-object-svg',
  'insert-component-code', 'insert-component-qr', 'insert-component-action', 'insert-component-embed', 'insert-component-auto-embed', 'insert-component-countdown', 'insert-component-notes',
  'insert-html-page', 'save-offline-page', 'capture-embed',
  'format-bold', 'format-italic', 'format-inline-code', 'format-highlight', 'format-strikethrough', 'format-underline', 'format-link',
  'deck-design', 'metadata', 'tag-slide', 'abstract',
  'view-panel-previews', 'view-panel-outline', 'view-slide-tab-pages', 'view-slide-tab-list', 'split-pasted-picture-row', 'paste-picture', 'duplicate-slide', 'move-current-slide-up', 'move-current-slide-down',
  'edit-speaker-notes', 'view-slide-panel', 'welcome-slide', 'welcome-outline', 'welcome-markdown',
  'view-slides', 'view-plain', 'view-markdown', 'previous-slide', 'next-slide', 'change-heading-level', 'change-slide-layout', 'view-strip', 'view-grid', 'fold-all', 'unfold-all', 'outline-collapse-all', 'outline-expand-all',
  'move-slide-to', 'move-section-to', 'select-section', 'clear-slide-selection', 'set-aside-slides', 'move-selected-slides-to',
  'search-slides-grid', 'go-to-line', 'search-next', 'search-previous',
  'normalize-triggers', 'undo', 'redo', 'new-slide', 'new-section', 'new-subsection', 'make-section', 'select-several-slides', 'promote-heading', 'demote-heading', 'bulleted-list', 'numbered-list', 'delete-slide', 'app.command-palette', 'help', 'settings-setup-folder', 'settings', 'check-for-updates', 'whats-new',
  'get-started-show-example', 'get-started-open-guide', 'get-started-show-guide-button'
]
assert.deepEqual(paletteCommands().map((command) => command.id), expectedPaletteIds, 'palette is generated in its existing order')
assert.equal(typeof objectPaletteCommands, 'function', 'object palette commands derive from the layout registry')
assert.deepEqual(
  objectPaletteCommands(LAYOUTS).map((command) => command.id),
  [
    'insert-object-table',
    'insert-object-mindmap',
    'insert-object-chart',
    'insert-object-mermaid',
    'insert-object-diagram',
    'insert-object-svg',
  ],
  'object palette command ids and order stay byte-identical'
)

// T27: the six object inserts also live in the Insert toolbar menu — after the four built-in
// items, under one group marker, with no keyboard shortcut and their menu-label variants.
const objectCommands = objectPaletteCommands(LAYOUTS)
for (const objectCommand of objectCommands) {
  assert.equal(objectCommand.toolbar?.menu, 'insert', `${objectCommand.id}: carries an Insert toolbar placement`)
  assert.equal(objectCommand.shortcutId, undefined, `${objectCommand.id}: no keyboard shortcut`)
  assert.equal(objectCommand.toolbar?.group, 'object', `${objectCommand.id}: shares one group marker (the menu's separator)`)
  assert.ok(Number.isFinite(objectCommand.toolbar?.order) && objectCommand.toolbar.order >= 100, `${objectCommand.id}: ordered after the built-in insert items`)
  assert.ok(objectCommand.toolbar?.menuLabel, `${objectCommand.id}: carries its menu-label variant`)
  assert.equal(objectCommand.palette.visible, true, `${objectCommand.id}: keeps its palette entry`)
}
assert.deepEqual(
  objectCommands.map((command) => command.toolbar.menuLabel),
  ['Table', 'Mindmap', 'Chart', 'Mermaid', 'Diagram…', 'SVG'],
  'menu labels use the menu-label variants, with the ellipsis exactly where the registry declares it'
)
const insertToolbar = toolbarCommands('insert').map((command) => command.id)
assert.deepEqual(
  insertToolbar,
  ['layout', 'image', 'search', 'insert-board-slide', 'icon-picker', 'insert-object-table', 'insert-object-mindmap', 'insert-object-chart', 'insert-object-mermaid', 'insert-object-diagram', 'insert-object-svg', 'new-sketch', 'insert-component-code', 'insert-component-qr', 'insert-component-action', 'insert-component-embed', 'insert-html-page', 'save-offline-page', 'insert-component-auto-embed', 'insert-component-countdown', 'insert-component-notes'],
  'the Insert toolbar menu is the five built-ins, then the six objects, then the components with HTML page… after Embed and speaker notes last, in order'
)

// ADR-0032 §4: every component-kind entry without an object door is inserted at the cursor from the
// Insert menu (own group) and reachable by the action bar; none of them is a picker choice.
const componentEntries = componentInsertEntries(LAYOUTS)
assert.deepEqual(
  componentEntries.map((entry) => entry.name),
  ['code', 'qr', 'action', 'embed', 'auto-embed', 'countdown', 'notes'],
  'the component inserts are the registry component entries that have no object door, then speaker notes'
)
// Speaker notes are written by the notes planner (privacy checked by the compiler's reading), never as a snippet.
assert.deepEqual(componentEntries.filter((entry) => entry.planner).map((entry) => [entry.name, entry.planner, entry.snippet]), [['notes', 'notes', '']])
const componentCommands = componentInsertCommands(LAYOUTS)
assert.deepEqual(componentCommands.map((command) => command.id), componentEntries.map((entry) => entry.commandId), 'one command per component entry')
for (const componentCommand of componentCommands) {
  assert.equal(componentCommand.toolbar?.menu, 'insert', `${componentCommand.id}: in the Insert menu`)
  assert.equal(componentCommand.toolbar?.group, 'component', `${componentCommand.id}: own group under its own separator`)
  assert.ok(componentCommand.toolbar.order > Math.max(...objectCommands.map((c) => c.toolbar.order)), `${componentCommand.id}: after the objects`)
  assert.equal(componentCommand.palette.visible, true, `${componentCommand.id}: palette entry`)
}
for (const entry of LAYOUTS.filter((candidate) => candidate.kind === 'component')) {
  assert.equal(isPickerEligible(entry), false, `${entry.name}: a component is not offered by the layout picker`)
  const hasDoor = entry.object !== undefined
    ? objectPaletteCommands(LAYOUTS).some((command) => command.id === `insert-object-${entry.name}`)
    : componentCommands.some((command) => command.id === `insert-component-${entry.name}`)
  assert.equal(hasDoor, true, `${entry.name}: every component entry is reachable from Insert`)
}
// Insert › HTML page… (roadmap insert-an-html-page-with-a-file-picker): in the Insert menu right after
// Embed, in the palette under its own name and the words people search with, and Insert embed /
// simulation still writes its template line.
const htmlPage = COMMAND_REGISTRY.find((command) => command.id === 'insert-html-page')
assert.equal(htmlPage?.label, 'Insert HTML page…')
assert.deepEqual([htmlPage.toolbar.menu, htmlPage.toolbar.group, htmlPage.toolbar.menuLabel], ['insert', 'component', 'HTML page…'])
assert.equal(htmlPage.shortcutId, undefined, 'no new keyboard chord')
for (const word of ['html', 'page', 'file', 'embed', 'simulation', 'import']) assert.ok(htmlPage.palette.keywords.includes(word), `palette finds it by "${word}"`)
assert.equal(componentEntries.find((entry) => entry.name === 'embed').snippet, '[Embed: https://example.com]', 'Insert embed / simulation keeps its template line')
assert.equal(componentEntries.find((entry) => entry.name === 'qr').snippet, '[QR: https://example.com | Label]', 'a component inserts its registry trigger unless it declares its own snippet')

// T27: ⌘⇧P is promoted to an explicit command — the Tools menu's "All commands" opens the palette,
// the palette does not list itself, and the shortcut stays owned by the command.
const paletteCommand = COMMAND_REGISTRY.filter((command) => command.id === 'app.command-palette')
assert.equal(paletteCommand.length, 1, 'app.command-palette exists exactly once in the registry')
const [commandPalette] = paletteCommand
assert.equal(commandPalette.shortcutId, 'app.command-palette', 'app.command-palette keeps its ⌘⇧P shortcut')
assert.deepEqual(
  [commandPalette.toolbar?.menu, commandPalette.toolbar?.order],
  ['tools', 45],
  'app.command-palette sits in the Tools menu between Settings and Keyboard shortcuts'
)
assert.equal(commandPalette.palette.visible, false, 'the palette does not list itself')
assert.equal(
  COMMAND_REGISTRY.filter((command) => command.shortcutId === 'app.command-palette').length,
  1,
  'no shortcut-only fallthrough duplicates the promoted command'
)
const toolsToolbar = toolbarCommands('tools')
assert.ok(
  toolsToolbar.findIndex((command) => command.id === 'settings') < toolsToolbar.findIndex((command) => command.id === 'app.command-palette')
  && toolsToolbar.findIndex((command) => command.id === 'app.command-palette') < toolsToolbar.findIndex((command) => command.id === 'help'),
  'All commands sits between Settings and Keyboard shortcuts in the resolved Tools menu'
)
assert.deepEqual(toolsToolbar.map(command => command.toolbar.menuLabel ?? command.label), [
  'Studio: record and edit', 'Sessions with an audience', 'Import PowerPoint…',
  'Settings', 'All commands', 'Keyboard shortcuts', 'Guide'
], 'the More menu uses the locked labels in order')
assert.equal(
  objectPaletteCommands(LAYOUTS.map((entry) => entry.name === 'svg'
    ? { ...entry, object: undefined }
    : entry))
    .some((command) => command.id === 'insert-object-svg'),
  false,
  'an entry without an object declaration contributes no palette command'
)
{
  const originalError = console.error
  const errors = []
  console.error = (...args) => { errors.push(args.map(String).join(' ')) }
  try {
    let derived
    assert.doesNotThrow(() => {
      derived = objectPaletteCommands([...LAYOUTS, futureObject])
    }, 'an object declaration outside the finite handler tuple must not stop module initialisation')
    assert.equal(
      derived.some((command) => command.id === 'insert-object-future-object'),
      false,
      'an object declaration without a finite palette handler is skipped'
    )
    assert.equal(
      errors.some((message) => message.includes('insert-object-future-object')),
      true,
      'the skipped object palette command reports its missing finite handler'
    )
  } finally {
    console.error = originalError
  }
}

assert.deepEqual(
  menuCommands().map((command) => [command.menu.path.join('/'), command.id]),
  [
    ['Edit', 'split-pasted-picture-row'], ['Edit', 'paste-picture'], ['Edit', 'duplicate-slide'], ['Edit', 'move-current-slide-up'], ['Edit', 'move-current-slide-down'],
    ['Edit', 'app.find'], ['Edit', 'replace-in-talk'], ['Edit', 'search-next'], ['Edit', 'search-previous'],
    ...TABLE_COMMAND_IDS.map(id => ['Edit/Table', id]),
    ['File', 'open-in-new-window'], ['File', 'welcome-slide'], ['File', 'welcome-outline'], ['File', 'welcome-markdown'],
    ['Help', 'check-for-updates'], ['Help', 'whats-new'], ['Help', 'help'], ['Insert', 'edit-image'], ['Insert', 'new-sketch'],
    ['Present', 'present-from-here'], ['Present', 'present-presenter'], ['Present', 'present-slide-window'],
    ['Present', 'present-window'], ['Present', 'plan-run'], ['Present', 'present-audience'],
    ['Slides', 'set-aside-slides'], ['Talk', 'toggle-inspector'], ['Talk', 'pathways'], ['Talk', 'copy-handout-link'], ['Talk', 'video-marker-add'],
    ['Talk', 'new-section'], ['Talk', 'new-subsection'], ['Talk', 'make-section'], ['Talk', 'select-several-slides'],
    ['Tools', 'tools-animated-video'], ['View', 'vault-gallery'],
    ['View', 'view-panel-previews'], ['View', 'view-panel-outline'], ['View', 'view-slide-tab-pages'], ['View', 'view-slide-tab-list'], ['View', 'edit-speaker-notes'], ['View', 'view-slide-panel'],
    ['View', 'previous-slide'], ['View', 'next-slide'],
    ['View', 'research-panel'], ['View', 'research-find'], ['View', 'scratchpad-panel']
  ],
  'window and authoring commands are in the native menus'
)

const expectedToolbarIds = {
  insert: ['layout', 'image', 'search', 'insert-board-slide', 'icon-picker', 'insert-object-table', 'insert-object-mindmap', 'insert-object-chart', 'insert-object-mermaid', 'insert-object-diagram', 'insert-object-svg', 'new-sketch', 'insert-component-code', 'insert-component-qr', 'insert-component-action', 'insert-component-embed', 'insert-html-page', 'save-offline-page', 'insert-component-auto-embed', 'insert-component-countdown', 'insert-component-notes'],
  deck: ['deck-design', 'pathways', 'metadata', 'abstract', 'refresh', 'normalize-triggers', 'delete-slide'],
  tools: ['studio', 'runs', 'importer', 'settings', 'app.command-palette', 'help', 'get-started-open-guide'],
  present: ['present-from-here', 'present-presenter', 'present-slide-window', 'present-window', 'plan-run']
}
for (const [menu, expectedIds] of Object.entries(expectedToolbarIds)) {
  assert.deepEqual(toolbarCommands(menu).map((command) => command.id), expectedIds, `${menu} toolbar menu resolves from the command register`)
}

const workspace = readFileSync(join(root, 'src/renderer/src/components/WorkspaceLayout.tsx'), 'utf8')
assert(!workspace.includes("{ id: 'toggle-inspector', title:"), 'WorkspaceLayout must not hand-maintain palette entries')
assert(workspace.includes('runRegisteredCommand'), 'renderer uses the shared command dispatch channel')
for (const menu of ['Insert', 'Tools', 'Present']) {
  const block = workspace.match(new RegExp(`<ToolbarMenu(?:(?!<ToolbarMenu)[\\s\\S])*?label="${menu}"(?:(?!<ToolbarMenu)[\\s\\S])*?/>`))?.[0] ?? ''
  assert(block, `${menu} ToolbarMenu exists`)
  assert(!/items=\{\[\s*\{[\s\S]*?label:/.test(block), `${menu} ToolbarMenu must not contain a literal inline item array`)
}
assert.match(workspace, /label=\{plainTalkTitle\(breadcrumbTitle\)\} title="Talk menu" items=\{toolbarItems\('deck'\)\}/)
assert(workspace.includes("toolbarItems('tools')"), 'Tools toolbar menu is generated from registered placements')
const handlerBlock = workspace.match(/commandHandlersRef\.current = (?:reportingHandlers\()?\{([\s\S]*?)\n  \}/)?.[1] ?? ''
const tableHandlers = handlerBlock.includes('TABLE_COMMAND_IDS.map(id => [id, () => runTableCommand(id)])') ? TABLE_COMMAND_IDS : []
const implementedHandlers = [...handlerBlock.matchAll(/^    (?:'([^']+)'|([a-z][\w-]*)):/gm)]
  .map((match) => match[1] ?? match[2]).concat(tableHandlers).sort()
const registeredHandlers = paletteCommands().map((command) => command.handlerId).sort()
assert.deepEqual(implementedHandlers, registeredHandlers, 'no registered command handler is missing or orphaned')
const implementedHandlerSet = new Set(implementedHandlers)
for (const command of COMMAND_REGISTRY.filter((entry) => entry.toolbar)) {
  assert(implementedHandlerSet.has(command.handlerId), `${command.id}: toolbar placement resolves to a renderer handler`)
  assert.equal(
    commandShortcutLabel(command),
    command.shortcutId ? (SHORTCUT_REGISTRY.find((shortcut) => shortcut.id === command.shortcutId)?.unbound ? 'no default' : SHORTCUT_REGISTRY.find((shortcut) => shortcut.id === command.shortcutId)?.keys) : '',
    `${command.id}: toolbar hint resolves from the shortcut registry`
  )
}
assert(workspace.includes('if (import.meta.env.DEV) throw new Error(`Toolbar command has no renderer handler:'), 'missing toolbar handlers fail loudly in development')

const deleteSlideCommand = paletteCommands().find((command) => command.id === 'delete-slide')
assert(deleteSlideCommand, 'delete-slide command exists')
assert.equal(
  commandShortcutLabel(deleteSlideCommand),
  '⌘⇧⌫',
  'without an override, delete-slide keeps the registry-curated multi-code display string'
)
assert.equal(
  commandShortcutLabel(deleteSlideCommand, '⌘⌥⌫'),
  '⌘⌥⌫',
  'with an override, delete-slide reflects the live override label'
)
for (const id of ['format-italic', 'format-inline-code', 'format-highlight', 'format-strikethrough', 'format-underline']) {
  const unbound = paletteCommands().find((command) => command.id === id)
  assert(unbound, `${id} command exists`)
  assert.equal(commandShortcutLabel(unbound), 'no default', `${id} palette row says no default`)
}

// Talk search 08: every talk-search action is a palette command carrying its registry key.
const TALK_SEARCH_COMMANDS = [
  ['find-talk', 'app.find-talk', '⇧⌘S'],
  ['add-talk-beside', 'slide-picker.add-beside', '⌘↵'],
  ['talk-beside', 'slide-picker.talk-beside', 'O'],
  ['close-talk-beside', 'slide-picker.close-beside', 'Esc'],
  ['select-whole-section', 'slide-picker.select-whole-section', '⇧⌘↵'],
  ['search-talks', 'app.sidebar-talks', '⌘⇧T']
]
for (const [id, shortcutId, keys] of TALK_SEARCH_COMMANDS) {
  const registered = paletteCommands().find((command) => command.id === id)
  assert(registered, `${id} is a palette command`)
  assert.equal(registered.palette.visible, true, `${id} is listed in the palette`)
  assert.equal(registered.shortcutId, shortcutId, `${id} carries ${shortcutId}`)
  assert.equal(commandShortcutLabel(registered), keys, `${id} shows ${keys} in the palette`)
}
// Dominik, 0.34.0-preview.8 check (28 Sep): the section key selects the whole section, it does not
// insert it; no palette entry still offers to insert a section.
assert.equal(paletteCommands().find((command) => command.id === 'select-whole-section')?.label, 'Select the focused slide’s whole section', 'the palette entry is Select the focused slide’s whole section')
assert.equal(paletteCommands().some((command) => /insert[^.]*section/i.test(command.label)), false, 'no palette entry says it inserts a section')

const uiBundleDir = mkdtempSync(join(root, '.test-command-ui-'))
const uiBundleUrl = pathToFileURL(join(uiBundleDir, 'bundle.mjs'))
let shortcutUi
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://talkweaver.test/' })
Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window })
Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document })
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator })
try {
  await build({
    stdin: {
      contents: [
        "import React from 'react'",
        "import { renderToStaticMarkup } from 'react-dom/server'",
        "import KeyboardHelp from './src/renderer/src/components/KeyboardHelp.tsx'",
        "import SlideContextMenu from './src/renderer/src/components/SlideContextMenu.tsx'",
        "export * from './src/renderer/src/keymap/surfaceKeys.ts'",
        "export { EDITOR_COMMANDS } from './src/renderer/src/keymap/registry.ts'",
        "export * from './src/renderer/src/components/SlideContextMenu.tsx'",
        "export * from './src/renderer/src/keymap/store.ts'",
        "export { keyboardSheet } from './src/shared/keyboard-sheet.ts'",
        "export function renderKeyboardHelp() {",
        "  return renderToStaticMarkup(React.createElement(KeyboardHelp, { isOpen: true, onClose() {} }))",
        "}",
        "export function renderSlidePickerKeys() {",
        "  return renderToStaticMarkup(React.createElement(KeyboardHelp, { isOpen: true, onClose() {}, view: 'slide-picker' }))",
        "}",
        "export function renderSlideContextMenu() {",
        "  return renderToStaticMarkup(React.createElement(SlideContextMenu, {",
        "    x: 0, y: 0, onAction() {}, onSetLayout() {}, onClose() {}",
        "  }))",
        "}"
      ].join('\n'),
      resolveDir: root,
      sourcefile: 'test-command-ui-entry.tsx'
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react/*', 'react-dom', 'react-dom/*', 'lucide-react', '@codemirror/*'],
    outfile: fileURLToPath(uiBundleUrl)
  })

  window.localStorage.setItem('tw-keymap-overrides', JSON.stringify({ highlight: 'Mod-Alt-h' }))
  shortcutUi = await import(`${uiBundleUrl.href}?t=${Date.now()}`)
  // The ⌘/ sheet (onboarding 0.38.1 ticket 04) shows one section at a time, so its rows are read
  // from the data function the sheet renders from: the live chord of a shortcut's row, by shortcut id.
  const { COMMAND_REGISTRY: sheetCommands } = await import(new URL('../src/shared/command-registry.ts', import.meta.url))
  const sheetRows = () => {
    const data = shortcutUi.keyboardSheet({
      place: null,
      chordOf: shortcutUi.liveShortcutLabel,
      defaultChordOf: (id) => { const row = SHORTCUT_REGISTRY.find((entry) => entry.id === id); return !row || row.unbound ? 'no default' : row.keys },
      canRun: () => false
    })
    return { data, rows: [...data.groups.flatMap((group) => group.rows), ...data.surfaces.flatMap((surface) => surface.rows)] }
  }
  const sheetRowOf = (shortcutId) => {
    const command = sheetCommands.find((candidate) => candidate.shortcutId === shortcutId)
    const row = sheetRows().rows.find((candidate) => candidate.key === command?.id)
    assert(row, `the cheat sheet lists the row of ${shortcutId}`)
    return row
  }
  assert.equal(
    shortcutUi.effectiveKeys('editor.highlight'),
    'Mod-Alt-h',
    'a valid persisted override is the effective binding'
  )
  assert.equal(
    typeof shortcutUi.liveShortcutLabel,
    'function',
    'the real keymap store exports the shared live shortcut-label resolver'
  )
  assert.equal(
    typeof shortcutUi.onKeymapChanged,
    'function',
    'the real keymap store exports the reactive keymap-change subscription'
  )
  let keymapChanges = 0
  const stopWatchingKeymap = shortcutUi.onKeymapChanged(() => { keymapChanges += 1 })
  window.dispatchEvent(new window.Event(shortcutUi.KEYMAP_CHANGED_EVENT))
  assert.equal(keymapChanges, 1, 'the keymap-change subscription delivers a rebind event')
  stopWatchingKeymap()
  window.dispatchEvent(new window.Event(shortcutUi.KEYMAP_CHANGED_EVENT))
  assert.equal(keymapChanges, 1, 'the keymap-change subscription removes its listener cleanly')
  assert.equal(
    typeof shortcutUi.objectMenuEntries,
    'function',
    'the context menu exposes its guarded registry-to-action projection'
  )
  {
    const originalError = console.error
    const errors = []
    console.error = (...args) => { errors.push(args.map(String).join(' ')) }
    try {
      const objectRows = shortcutUi.objectMenuEntries([...LAYOUTS, futureObject])
      assert.deepEqual(
        objectRows.map((entry) => entry.name),
        ['table', 'mindmap', 'chart', 'mermaid', 'diagram', 'svg'],
        'the guarded context-menu projection keeps the six mockup rows in order'
      )
      assert.equal(
        errors.some((message) => message.includes('insert-future-object')),
        true,
        'an unknown registry-derived context-menu action is reported and filtered'
      )
    } finally {
      console.error = originalError
    }
  }
  assert.equal(
    [...shortcutUi.renderSlideContextMenu().matchAll(/data-slide-action="insert-[^"]+"/g)].length,
    6,
    'the rendered Insert object group remains the six mockup rows'
  )
  assert.equal(
    shortcutUi.liveShortcutLabel('editor.highlight'),
    '⌘⌥H',
    'the shared live label maps a shortcut id to its stored editor-command override'
  )
  assert.equal(
    shortcutUi.liveCommandShortcutLabel({ shortcutId: 'editor.highlight' }),
    '⌘⌥H',
    'toolbar and palette command labels resolve the live override behaviourally'
  )
  assert.equal(
    sheetRowOf('editor.highlight').chord,
    '⌘⌥H',
    'the cheat sheet renders the live highlight override'
  )
  assert.equal(sheetRowOf('editor.highlight').was, 'no key', 'and marks it rebound, with the chord it was')
  assert.match(
    shortcutUi.renderSlideContextMenu(),
    /⌘⌥H/,
    'the ⌘K formatting group renders the same live highlight override'
  )

  window.localStorage.setItem('tw-keymap-overrides', JSON.stringify({ highlight: 'Mod-' }))
  assert.equal(
    shortcutUi.effectiveKeys('editor.highlight'),
    '',
    'a malformed persisted override is not displayed as an effective binding'
  )
  assert.equal(
    shortcutUi.buildEditorKeyBindings().some((binding) => binding.key === 'Mod-'),
    false,
    'the same malformed persisted override cannot create a firing binding'
  )
  assert.equal(
    shortcutUi.liveShortcutLabel('editor.highlight'),
    'no default',
    'a malformed override falls back to the command’s truthful unbound label'
  )
  assert.equal(
    shortcutUi.liveCommandShortcutLabel({ shortcutId: 'editor.highlight' }),
    'no default',
    'toolbar and palette command labels reject the same malformed override'
  )

  // ── Talk search 08: the talk-search keys in the cheat sheet and the picker's hint bar, and
  //    rebinding them. ──
  window.localStorage.setItem('tw-keymap-overrides', '{}')
  const sheetRow = (shortcutId) => sheetRowOf(shortcutId).chord
  for (const [shortcutId, keys] of [
    ['app.previous-slide', '⌘↑ / Page Up'],
    ['app.next-slide', '⌘↓ / Page Down'],
    ['app.find-talk', '⇧⌘S'],
    ['slide-picker.add-beside', '⌘↵'],
    ['slide-picker.talk-beside', 'O'],
    ['slide-picker.close-beside', 'Esc'],
    ['slide-picker.select-whole-section', '⇧⌘↵'],
    ['app.sidebar-talks', '⌘⇧T'],
    ['browser.filter', '/'],
    ['slide-picker.select-section', 'S'],
    ['browser.sort', 'S']
  ]) assert.equal(sheetRow(shortcutId), keys, `the cheat sheet row of ${shortcutId} shows ${keys}`)
  const sheetHeadings = sheetRows().data.groups.map((group) => group.taskGroup)
  assert(sheetHeadings.includes('Reuse slides'), 'the cheat sheet has a Reuse slides section (a task group) for the talk-search keys; the old Slide picker · Talks name is no longer shown')
  assert(!sheetHeadings.includes('Slide picker · Talks'), 'the old group name is not shown')
  // The Slide Browser's keys are listed in the cheat sheet (no resident hint bar): its view section, from the registry.
  const hintKeys = (markup, id) => {
    const label = SHORTCUT_REGISTRY.find((entry) => entry.id === id)?.label ?? id
    const row = markup.match(new RegExp(`<span class="kbd-sheet-label">${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</span><kbd class="kbd-sheet-chord">([^<]*)</kbd>`))
    return row ? row[1] : ''
  }
  const hints = shortcutUi.renderSlidePickerKeys()
  assert.equal(hintKeys(hints, 'slide-picker.talk-beside'), 'O', 'the sheet shows O for talk beside')
  assert.equal(hintKeys(hints, 'slide-picker.select-whole-section'), '⇧⌘↵', 'the sheet shows ⇧⌘↵ for select whole section')
  assert.equal(hintKeys(hints, 'slide-picker.select-section'), 'S', 'the sheet shows S for select section')
  assert.equal(hintKeys(hints, 'slide-picker.move'), '↑ ↓ ← →', 'the sheet shows the four arrows')

  const surface = shortcutUi.EDITOR_COMMANDS.filter((command) => command.surface)
  assert.deepEqual(
    surface.map((command) => [command.id, command.shortcutId, command.category]),
    [
      ['new-section', 'editor.new-section', 'Outlining'],
      ['new-subsection', 'editor.new-subsection', 'Outlining'],
      ['view-slides', 'app.view-slides', 'See the talk'],
      ['view-grid', 'app.view-grid', 'See the talk'],
      ['view-plain', 'app.view-plain', 'See the talk'],
      ['view-markdown', 'app.view-markdown', 'See the talk'],
      ['previous-slide', 'app.previous-slide', 'See the talk'],
      ['next-slide', 'app.next-slide', 'See the talk'],
      ['check-for-updates', 'app.check-for-updates', 'Set up TalkWeaver'],
      ['whats-new', 'app.whats-new', 'Set up TalkWeaver'],
      ['research-panel', 'app.research-panel', 'Shape the talk'],
      ['research-find', 'app.research-find', 'Shape the talk'],
      ['pathways', 'app.pathways', 'Shape the talk'],
      ['add-to-pathway', 'app.add-to-pathway', 'Shape the talk'],
      ['present-from-here', 'app.present-current', 'Present'],
      ['present-presenter', 'app.present', 'Present'],
      ['present-pathway', 'app.present-pathway', 'Shape the talk'],
      ['set-aside-slides', 'app.set-aside', 'Outlining'],
      ['search-slides-grid', 'app.grid-search', 'See the talk'],
      ['search-next', 'app.search-next', 'See the talk'],
      ['search-previous', 'app.search-previous', 'See the talk'],
      ['research-rename', 'research.rename', 'Shape the talk'],
      ['research-change-kind', 'research.change-kind', 'Shape the talk'],
      ['research-delete', 'research.delete', 'Shape the talk'],
      ['research-move', 'research.move', 'Shape the talk'],
      ['research-copy', 'research.copy', 'Shape the talk'],
      ['research-insert-here', 'research.insert-here', 'Shape the talk'],
      ['research-insert', 'research.insert', 'Shape the talk'],
      ['research-make-slide', 'research.make-slide', 'Shape the talk'],
      ['research-open', 'research.open', 'Shape the talk'],
      ['research-previous', 'research.previous', 'Shape the talk'],
      ['research-next', 'research.next', 'Shape the talk'],
      ['research-scope', 'research.scope', 'Shape the talk'],
      ['research-close', 'research.close', 'Shape the talk'],
      ['research-copy-reference', 'research.copy-reference', 'Shape the talk'],
      ['research-reveal', 'research.reveal', 'Shape the talk'],
      ['research-source', 'research.source', 'Shape the talk'],
      ['research-used-in', 'research.used-in', 'Shape the talk'],
      ['research-scope-talk', 'research.scope-talk', 'Shape the talk'],
      ['research-scope-research', 'research.scope-research', 'Shape the talk'],
      ['research-scope-everything', 'research.scope-everything', 'Shape the talk'],
      ['research-retry', 'research.retry', 'Shape the talk'],
      ['find-talk', 'app.find-talk', 'Reuse slides'],
      ['image', 'app.image-search', 'Build a slide'],
      ['app.find', 'app.find', 'See the talk'],
      ['replace-in-talk', 'app.replace-in-talk', 'See the talk'],
      ['talk-search-move-next', 'talk-search-move-next', 'See the talk'],
      ['talk-search-move-previous', 'talk-search-move-previous', 'See the talk'],
      ['talk-search-go', 'talk-search-go', 'See the talk'],
      ['talk-search-go-previous', 'talk-search-go-previous', 'See the talk'],
      ['talk-search-close', 'talk-search-close', 'See the talk'],
      ['find-slides', 'app.find-slides', 'See the talk'],
      ['find-icons', 'app.find-icons', 'Build a slide'],
      ['add-beside', 'slide-picker.add-beside', 'Reuse slides'],
      ['vault-explorer.open-window', 'vault-explorer.open-window', 'Manage talks'],
      ['talk-beside', 'slide-picker.talk-beside', 'Reuse slides'],
      ['close-beside', 'slide-picker.close-beside', 'Reuse slides'],
      ['select-whole-section', 'slide-picker.select-whole-section', 'Reuse slides']
    ],
    'rebindable surface commands appear in Settings under their registered task groups'
  )
  assert.deepEqual(
    Object.entries(shortcutUi.SURFACE_KEYS),
    surface.map((command) => [command.id, command.shortcutId]),
    'every rebindable surface key has its Settings row under the same local id'
  )
  const editorKeys = shortcutUi.buildEditorKeyBindings().map((binding) => binding.key)
  for (const key of ['o', 'Mod-Shift-Enter', 'Mod-Shift-s']) {
    assert.equal(editorKeys.includes(key), false, `a surface key (${key}) is never an editor binding, so O still types in the editor`)
  }
  assert.equal(editorKeys.filter(key => key === 'Mod-Enter').length, 1, 'Mod-Enter keeps its existing editor owner')
  const press = (key, modifiers = {}) => new window.KeyboardEvent('keydown', { key, ...modifiers })
  assert.equal(shortcutUi.surfaceKey(press('o'), 'talk-beside'), true, 'O is talk beside by default')
  assert.equal(shortcutUi.surfaceKey(press('Enter', { metaKey: true, shiftKey: true }), 'select-whole-section'), true, '⇧⌘↵ is select whole section by default')
  assert.equal(shortcutUi.surfaceKey(press('Enter', { metaKey: true }), 'select-whole-section'), false, '⌘↵ alone is not select whole section (it inserts the selected slides)')
  assert.equal(shortcutUi.surfaceKey(press('s', { metaKey: true, shiftKey: true }), 'find-talk'), true, '⇧⌘S is Find a talk by default')
  assert.equal(shortcutUi.surfaceKey(press('Enter', { metaKey: true }), 'add-beside'), true, '⌘↵ is add beside by default')
  assert.equal(shortcutUi.surfaceKey(press('Enter', { metaKey: true }), 'vault-explorer.open-window'), true, '⌘↵ opens the selected Explorer result in a new window')
  assert.equal(shortcutUi.surfaceKey(press('Escape'), 'close-beside'), true, 'Esc closes the talk beside by default')
  assert.equal(shortcutUi.isTypingKey(press('o')), true, 'a plain O is typing in a field')
  assert.equal(shortcutUi.isTypingKey(press('Enter', { metaKey: true })), false, 'a chord is never typing')

  // Rebound in Settings (the override store): the new key acts, the old one no longer does, and the
  // cheat sheet, the hint bar and the palette hint all show the new key.
  window.localStorage.setItem('tw-keymap-overrides', JSON.stringify({ 'talk-beside': 'Mod-Alt-o', 'select-whole-section': 'Alt-Enter' }))
  assert.equal(shortcutUi.surfaceKey(press('o', { metaKey: true, altKey: true }), 'talk-beside'), true, 'a rebound talk beside answers its new key')
  assert.equal(shortcutUi.surfaceKey(press('o'), 'talk-beside'), false, 'and no longer its old O')
  assert.equal(shortcutUi.surfaceKey(press('Enter', { altKey: true }), 'select-whole-section'), true, 'a rebound select whole section answers ⌥↵')
  assert.equal(shortcutUi.surfaceKey(press('Enter', { metaKey: true, shiftKey: true }), 'select-whole-section'), false, 'and no longer ⇧⌘↵')
  assert.equal(shortcutUi.liveShortcutLabel('slide-picker.talk-beside'), '⌘⌥O', 'the live label follows the rebind')
  assert.equal(shortcutUi.liveCommandShortcutLabel(paletteCommands().find((command) => command.id === 'talk-beside')), '⌘⌥O', 'the palette row shows the rebind')
  assert.equal(sheetRowOf('slide-picker.talk-beside').chord, '⌘⌥O', 'the cheat sheet shows the rebind')
  assert.equal(sheetRowOf('slide-picker.talk-beside').was, 'O', 'and marks it rebound with what it was')
  assert.equal(hintKeys(shortcutUi.renderSlidePickerKeys(), 'slide-picker.talk-beside'), '⌘⌥O', 'the sheet shows the rebind')
  assert.equal(hintKeys(shortcutUi.renderSlidePickerKeys(), 'slide-picker.select-whole-section'), '⌥↵', 'the sheet shows the rebound select whole section')
  assert.equal(shortcutUi.buildEditorKeyBindings().some((binding) => binding.key === 'Mod-Alt-o'), false, 'a rebound surface key is still not an editor binding')

  window.localStorage.setItem('tw-keymap-overrides', '{}')
  assert(
    sheetRows().rows.some((row) => row.chord === 'no key' && row.was === null),
    'the cheat sheet says "no key" for a command with no chord (onboarding ticket 04; the older no-default wording is the Settings and toolbar vocabulary)'
  )
  assert.match(
    shortcutUi.renderSlideContextMenu(),
    /no default/,
    'the ⌘K formatting group uses the shared no-default vocabulary'
  )
} finally {
  dom.window.close()
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
  else delete globalThis.window
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
  else delete globalThis.document
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
  else delete globalThis.navigator
  rmSync(uiBundleDir, { recursive: true, force: true })
}

const main = readMainSource()
assert(!main.includes("label: 'Inspector mode'"), 'main menu item must be generated from the command register')
assert(main.includes('menuCommands()'), 'main menu builder consumes the command register')
const osRoleAllowlist = new Map([
  ['appMenu', 'macOS-standard application menu, including About and Quit'],
  ['fileMenu', 'Electron-standard File menu'],
  ['editMenu', 'OS-standard undo, cut, copy, paste and selection roles'],
  ['togglefullscreen', 'Standard full-screen role retained in the single generated View menu'],
  ['windowMenu', 'OS-standard window management roles'],
  ['close', 'OS-standard Close Window role in the File menu, beside New Window']
])
const menuSource = readMainSource((code, file) => {
  if (file !== 'src/main/app-menu.ts') return code
  const macMenu = functionBody(code, 'macAppMenu')
  const systemRoles = ['about', 'services', 'hide', 'hideOthers', 'unhide', 'quit']
  return code.replace(macMenu, systemRoles.reduce((body, role) => body.replace(`{ role: '${role}' }`, ''), macMenu))
})
const nativeRoles = [...menuSource.matchAll(/\{ role: '([^']+)'(?: as const)? \}/g)].map((match) => match[1])
assert.deepEqual(nativeRoles.filter((role) => !osRoleAllowlist.has(role)), [], 'native menu role needs a command or justified OS allowlist entry')

// The seven Quote form commands narrow by name: the palette matches the whole query as a substring of the
// title or one keyword (CommandMenu.tsx), so a form's own name must reach only that form.
{
  const forms = COMMAND_REGISTRY.filter((command) => command.id.startsWith('quote-form-'))
  const paletteFilter = (query) => {
    const q = query.toLowerCase()
    return forms.filter((command) => command.label.toLowerCase().includes(q) || command.palette.keywords.some((keyword) => keyword.toLowerCase().includes(q))).map((command) => command.id)
  }
  assert.equal(forms.length, 7)
  for (const [id, name] of [['auto', 'Automatic'], ['plain', 'Plain'], ['tweet', 'Tweet'], ['video', 'Video'], ['book', 'Book'], ['paper', 'Paper'], ['web', 'Web']]) {
    assert.deepEqual(paletteFilter(name), [`quote-form-${id}`], `typing "${name}" lists only its own form`)
    assert.deepEqual(paletteFilter(`Quote form: ${name}`), [`quote-form-${id}`], `typing "Quote form: ${name}" lists only its own form`)
  }
  assert.equal(paletteFilter('quote form').length, 7, 'the shared words still list all seven')
}

console.log(`command registry parity: ${COMMAND_REGISTRY.length} commands, ${expectedPaletteIds.length} palette entries, ${menuCommands().length} custom menu item`)

// Work files ticket 30: every command of the pre-work build is registered, listed in the Tools window's
// palette with keywords, has a Tools-scope key (or says it has none), and no chord is held twice.
{
  const WANTED = {
    'tools-animated-video': ['Animated video…', null],
    'tools-view-runs': ['Runs', 'Mod-4'], 'tools-view-published': ['Published pages', 'Mod-5'], 'tools-view-workfiles': ['Work files', 'Mod-6'],
    'tools-plan-run': ['Plan a Run…', 'Mod-Alt-n'], 'tools-edit-plan': ['Edit plan', 'Mod-Alt-e'], 'tools-plan-like-this': ['Plan the next Run like this', 'Mod-Shift-d'],
    'tools-publish': ['Publish for this run', 'Mod-Alt-u'], 'tools-unpublish': ['Unpublish', null], 'tools-go-live': ['Go live', 'Mod-Alt-l'],
    'tools-open-run': ['Open run', 'Mod-Alt-o'], 'tools-copy-link': ['Copy link', 'Mod-Shift-c'], 'tools-copy-invitation': ['Copy invitation text', 'Mod-Alt-c'],
    'tools-new-work-file': ['New work file…', 'Mod-Shift-n']
  }
  assert.deepEqual(toolsWindowCommands().map((command) => command.id), Object.keys(WANTED), 'the Tools window palette lists the pre-work build\'s commands')
  for (const command of toolsWindowCommands()) {
    const [label, code] = WANTED[command.id]
    assert.equal(command.label, label, `${command.id}: label`)
    assert.equal(command.scope, 'tools', `${command.id}: Tools scope`)
    assert(command.palette.visible && command.palette.keywords.length >= 3, `${command.id}: palette keywords`)
    const shortcut = command.shortcutId ? SHORTCUT_REGISTRY.find((entry) => entry.id === command.shortcutId) : null
    assert.equal(shortcut?.codes[0] ?? null, code, `${command.id}: default key`)
    if (shortcut) assert.equal(shortcut.scope, 'tools', `${command.id}: its key is a Tools-scope key`)
    assert.equal(listedPaletteCommands().includes(command), false, `${command.id}: not in the editor palette (it works in the Tools window)`)
  }
  for (const id of ['attach-prework', 'attach-postwork']) {
    const command = COMMAND_REGISTRY.find((entry) => entry.id === id)
    assert(command?.palette.visible && command.palette.keywords.length >= 3, `${id}: in the editor palette with keywords`)
    assert.equal(command.shortcutId, undefined, `${id}: no default key (it needs the Metadata table on show)`)
  }
  assert(TOOLS_RUN_COMMAND_IDS.every((id) => id in WANTED), 'the Run-page commands are Tools commands')
  assert.deepEqual([...TOOLS_RUN_COMMAND_IDS].sort(), ['tools-copy-invitation', 'tools-copy-link', 'tools-edit-plan', 'tools-go-live', 'tools-plan-like-this', 'tools-publish', 'tools-unpublish'], 'the commands that need a Run page on show')
  // No chord twice in the Tools scope, and none already held anywhere else in the registry (the Tools window is a
  // window of its own, so the second half is a rule the sweep chose, not a technical need).
  const toolsRows = SHORTCUT_REGISTRY.filter((entry) => entry.scope === 'tools')
  const held = new Map()
  for (const entry of SHORTCUT_REGISTRY) for (const code of entry.codes) held.set(code, [...(held.get(code) ?? []), entry])
  for (const entry of toolsRows) for (const code of entry.codes) {
    const holders = held.get(code).filter((other) => other !== entry)
    // The window-numbered view keys repeat the editor's, as ⌘1 to ⌘3 already do (the Tools window is a window of its own).
    const elsewhere = holders.filter((other) => !/^Mod-\d$/.test(code))
    assert.deepEqual(elsewhere.map((other) => other.id), [], `${entry.id}: ${code} is held by no other command`)
  }
  assert.equal(new Set(toolsRows.flatMap((entry) => entry.codes)).size, toolsRows.flatMap((entry) => entry.codes).length, 'no chord is shared inside the Tools scope')
  // The three Tools views and the Importer-window trio do not overlap: ⌘1 to ⌘3 stay Studio, History and the Importer.
  const numbered = toolsRows.flatMap((entry) => entry.codes).filter((code) => /^Mod-\d$/.test(code))
  assert.deepEqual(numbered, ['Mod-4', 'Mod-5', 'Mod-6'], 'the new views take ⌘4 to ⌘6')
  // Electron\'s default View menu holds ⌘R, ⇧⌘R, ⌥⌘I and the zoom keys; the OS holds ⌘⌥D (Dock).
  const reserved = new Set(['Mod-r', 'Mod-Shift-r', 'Mod-Alt-i', 'Mod-0', 'Mod-=', 'Mod--', 'Mod-Alt-d', 'Mod-Shift-p', 'Mod-Shift-k', 'Mod-k', 'Mod-p', 'Mod-f', 'Mod-Shift-f', 'Mod-,', 'Mod-/', 'Mod-w', 'Mod-q', 'Mod-m', 'Mod-h', 'Mod-c', 'Mod-v', 'Mod-x', 'Mod-a', 'Mod-z'])
  assert.deepEqual(toolsRows.flatMap((entry) => entry.codes).filter((code) => reserved.has(code)), [], 'no Tools key takes a reserved, OS or default-menu chord')
}
console.log('Tools-window commands: ok')
