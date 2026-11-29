import { strict as assert } from 'node:assert'
import { installTestDom, TestEvent } from './test-dom.mjs'

const { mountTableEditor, moveColumn, moveRow } =
  await import(new URL('../src/renderer/src/objects/table-editor.ts', import.meta.url))
const {
  mountObjectEditor,
  objectEditorCommitRefusal,
  objectEditorReplacement,
  planObjectEditorCommit,
} =
  await import(new URL('../src/renderer/src/objects/registry.ts', import.meta.url))
const { detectObjectBlocks } =
  await import(new URL('../src/renderer/src/extensions/objectBlocks/detect.ts', import.meta.url))
const { LAYOUTS } =
  await import(new URL('../src/shared/layout-registry/entries.ts', import.meta.url))

const table = {
  cells: [['A', 'B'], ['1', '2'], ['3', '4']],
  alignments: ['left', 'right'],
}
const right = moveColumn(table, 0, 1)
assert.deepEqual(right.cells[0], ['B', 'A'])
assert.deepEqual(right.alignments, ['right', 'left'], 'alignment travels with its column')
assert.equal(moveColumn(table, 1, 1), table, 'edge move is a no-op returning the same object')
assert.equal(moveRow(table, 0, 1), table, 'the header row never moves')
assert.deepEqual(moveRow(table, 1, 1).cells, [['A', 'B'], ['3', '4'], ['1', '2']])

// Table commands are pure edits over the same model the grid saves.
const tableEdits = await import('../src/shared/objects/table-edits.ts')
const at = { row: 1, column: 1 }
const run = (edit, cell = at, options = {}) => tableEdits.editTable(table, cell, edit, options)
assert.deepEqual(run({ type: 'row', action: 'insert' })?.cells, [['A', 'B'], ['1', '2'], ['', ''], ['3', '4']])
assert.deepEqual(run({ type: 'row', action: 'insert', before: true })?.cells, [['A', 'B'], ['', ''], ['1', '2'], ['3', '4']])
assert.deepEqual(run({ type: 'row', action: 'move', delta: 1 })?.cells, [['A', 'B'], ['3', '4'], ['1', '2']])
assert.deepEqual(run({ type: 'row', action: 'move', delta: -1 }, { row: 0, column: 0 }, { topHeader: false })?.cells, table.cells)
assert.deepEqual(run({ type: 'row', action: 'move', delta: 1 }, { row: 0, column: 0 }, { topHeader: false })?.cells, [['1', '2'], ['A', 'B'], ['3', '4']])
assert.deepEqual(run({ type: 'row', action: 'delete' })?.cells, [['A', 'B'], ['3', '4']])
assert.deepEqual(run({ type: 'column', action: 'insert', before: true })?.cells, [['A', '', 'B'], ['1', '', '2'], ['3', '', '4']])
assert.deepEqual(run({ type: 'column', action: 'insert' })?.cells, [['A', 'B', ''], ['1', '2', ''], ['3', '4', '']])
assert.deepEqual(run({ type: 'column', action: 'move', delta: -1 })?.alignments, ['right', 'left'])
assert.deepEqual(run({ type: 'column', action: 'move', delta: 1 }, { row: 0, column: 0 })?.alignments, ['right', 'left'])
assert.deepEqual(run({ type: 'column', action: 'delete' })?.cells, [['A'], ['1'], ['3']])
for (const alignment of ['left', 'center', 'right']) {
  assert.equal(run({ type: 'align', alignment })?.alignments[1], alignment)
}
for (const [style, markdown] of [['bold', '**2**'], ['italic', '*2*'], ['highlight', '==2==']]) {
  const edit = { type: 'format', style }
  const formatted = run(edit)
  assert.equal(formatted.cells[1][1], markdown)
  assert.equal(tableEdits.editTable(formatted, at, edit).cells[1][1], '2')
}
const bold = run({ type: 'format', style: 'bold' })
assert.equal(tableEdits.editTable(bold, at, { type: 'format', style: 'italic' }).cells[1][1], '**_2_**')
for (const [style, value] of [['bold', '**a** and **b**'], ['italic', '*a* b *c*']]) {
  const mixed = { ...table, cells: [['A', 'B'], ['cell', value]] }
  let refused = ''
  assert.equal(tableEdits.editTable(mixed, at, { type: 'format', style }, { onRefusal: reason => { refused = reason } }), mixed)
  assert.match(refused, /already contains/)
}
const withCode = { ...table, cells: [['A', 'B'], ['cell', '**Use `**` here**']] }
assert.equal(tableEdits.editTable(withCode, at, { type: 'format', style: 'bold' }).cells[1][1], 'Use `**` here')
for (const [scope, token] of [['cell', '{mark}'], ['row', '{mark=row}'], ['column', '{mark=column}']]) {
  const edit = { type: 'shade', scope }
  const shaded = run(edit)
  assert.equal(shaded.cells[1][1], '2 ' + token)
  const sameScope = scope === 'row' ? { row: 1, column: 0 } : scope === 'column' ? { row: 0, column: 1 } : at
  assert.deepEqual(tableEdits.editTable(shaded, sameScope, edit).cells, table.cells)
}
for (const key of ['check', 'x', 'lucide:flame!']) {
  const icon = run({ type: 'icon', key }, { row: 0, column: 0 })
  assert.equal(icon.cells[0][0], '{icon=' + key + '} A')
  assert.deepEqual(tableEdits.editTable(icon, { row: 0, column: 0 }, { type: 'icon', key: null }).cells, table.cells)
}
assert.equal(run({ type: 'icon', key: 'bad} | source' }), table)
const legacyOptions = { resolveLegacyIcon: key => ['check', 'user', 'svgl:github'].includes(key) ? key : null }
for (const value of ['Alice {check}', 'Alice{check}', 'Alice :check:', 'Alice svgl:github']) {
  const key = value.includes('github') ? 'svgl:github' : 'check'
  const legacy = { ...table, cells: [['A', 'B'], ['1', value], ['3', '4']] }
  const change = edit => tableEdits.editTable(legacy, at, edit, legacyOptions).cells[1][1]
  for (const [style, formatted] of [['bold', '**Alice**'], ['italic', '*Alice*'], ['highlight', '==Alice==']]) {
    assert.equal(change({ type: 'format', style }), `{icon=${key}} ${formatted}`, value)
  }
  for (const [scope, mark] of [['cell', '{mark}'], ['row', '{mark=row}'], ['column', '{mark=column}']]) {
    const shaded = tableEdits.editTable(legacy, at, { type: 'shade', scope }, legacyOptions)
    assert.equal(shaded.cells[1][1], value + ' ' + mark)
    assert.equal(tableEdits.editTable(shaded, at, { type: 'icon', key: null }, legacyOptions).cells[1][1], 'Alice ' + mark)
    assert.equal(tableEdits.editTable(shaded, at, { type: 'shade', scope }, legacyOptions).cells[1][1], value)
  }
  assert.equal(change({ type: 'icon', key: 'x' }), '{icon=x} Alice')
  assert.equal(change({ type: 'icon', key: null }), 'Alice')
  assert.equal(change({ type: 'align', alignment: 'center' }), 'Alice {icon=' + key + '}')
  assert.equal(tableEdits.editTable(legacy, at, { type: 'icon', key: null }), legacy, 'pipe tables keep shorthand literal')
}
assert.equal(run({ type: 'row', action: 'delete' }, { row: 0, column: 0 }, { topHeader: true }), table)
assert.deepEqual(run({ type: 'row', action: 'delete' }, { row: 0, column: 0 }).cells, [['1', '2'], ['3', '4']])
assert.deepEqual(run({ type: 'row', action: 'insert', before: true }, { row: 0, column: 0 }).cells,
  [['', ''], ['A', 'B'], ['1', '2'], ['3', '4']])
assert.equal(run({ type: 'column', action: 'delete' }, { row: 99, column: 0 }), table)
assert.deepEqual(table.cells, [['A', 'B'], ['1', '2'], ['3', '4']], 'commands never mutate their input')
assert.deepEqual(run({ type: 'row', action: 'move', delta: -1 }, { row: 2, column: 0 }).cells,
  [['A', 'B'], ['3', '4'], ['1', '2']])
const marked = { ...table, cells: [['A', 'B'], ['1 {mark=column}', '2 {mark=column} {mark=row}'], ['3', '4 {mark=column}']] }
assert.deepEqual(tableEdits.editTable(marked, at, { type: 'row', action: 'delete' }, { topHeader: true }).cells,
  [['A', 'B'], ['3 {mark=column}', '4 {mark=column}']])

const { TABLE_ACTIONS, TABLE_COMMAND_IDS } = await import('../src/shared/objects/table-commands.ts')
const { COMMAND_REGISTRY } = await import('../src/shared/command-registry.ts')
const settingsSource = '## Topic\n\n### Sample\n{id=specimen}{table-header=off}\n\n| A | B |\n|-|-|\n| C | D |\n'
for (const id of TABLE_COMMAND_IDS) {
  const command = COMMAND_REGISTRY.find(entry => entry.id === id)
  assert.ok(command?.palette.visible && command.menu && command.shortcutId, id + ' is discoverable and rebindable')
  const [, action] = TABLE_ACTIONS[id]
  if (action.type === 'headers') {
    const edited = tableEdits.setTableSetting(settingsSource, 'specimen', action)
    assert.match(edited, new RegExp('\\{headers=' + action.value + '\\}'))
    assert.equal(edited.slice(edited.indexOf('|')), settingsSource.slice(settingsSource.indexOf('|')))
    assert.equal(detectObjectBlocks(edited)[0].tableStyle.headers, action.value)
  } else if (action.type === 'empty') {
    const withBlank = settingsSource.replace('{id=specimen}', '{id=specimen}{empty=blank}')
    const edited = tableEdits.setTableSetting(action.value === 'dash' ? withBlank : settingsSource, 'specimen', action)
    assert.equal(detectObjectBlocks(edited)[0].tableStyle.blankEmpty, action.value === 'blank')
  }
}

const dom = installTestDom()
try {
  const spaced = '| A| B  |\n| - | -----: |\n| untouched\t| a<br />b |\n| C|  D  |'
  for (const edit of [
    { type: 'row', action: 'move', delta: 1 },
    { type: 'row', action: 'insert', before: true },
    { type: 'row', action: 'delete' },
  ]) {
    const grid = mountTableEditor(spaced)
    assert.equal(grid.tableGrid.edit(edit), null, 'row commands protect the active top header')
    assert.equal(grid.serialise(), spaced)
    grid.destroy()
  }
  const spacedGrid = mountTableEditor(spaced)
  const iconEdit = spacedGrid.tableGrid.edit({ type: 'icon', key: 'check' })
  assert(iconEdit)
  iconEdit.apply()
  const edited = spaced.replace('| A|', '| {icon=check} A|')
  assert.equal(spacedGrid.serialise(), edited, 'a cell command preserves other cells and separator bytes')
  const [spacedBlock] = detectObjectBlocks(spaced)
  assert.deepEqual(planObjectEditorCommit(spacedBlock, spaced, edited),
    { ok: true, change: { from: 2, to: 2, insert: '{icon=check} ' } })
  spacedGrid.destroy()
  const blockedMove = mountTableEditor(spaced)
  const firstBody = blockedMove.element.querySelector('textarea[data-row="1"][data-column="0"]')
  firstBody.focus()
  firstBody.dispatchEvent(new TestEvent('keydown', { key: 'ArrowUp', metaKey: true, shiftKey: true }))
  assert.equal(document.activeElement, firstBody, 'a refused Command-Shift-Up leaves focus in the body cell')
  assert.equal(blockedMove.serialise(), spaced)
  blockedMove.destroy()

  const ordinarySource = '| a | b |\n| --- | --- |\n| c | d |\n'
  let ordinaryCommit = null
  const ordinaryShell = mountObjectEditor(
    { kind: 'gfm-table', from: 0, to: ordinarySource.length, source: ordinarySource },
    {
      commit: (next) => {
        ordinaryCommit = objectEditorReplacement(
          { kind: 'gfm-table', from: 0, to: ordinarySource.length, source: ordinarySource },
          next
        )
        return { ok: true }
      },
    }
  )
  const ordinaryCell = ordinaryShell.querySelector('.tge')
    ?.querySelectorAll('textarea')
    .find((area) => area.dataset.row === '0' && area.dataset.column === '0')
  assert(ordinaryCell, 'the ordinary pipe table mounts cell (0,0)')
  ordinaryCell.value = 'A'
  ordinaryCell.dispatchEvent(new TestEvent('input'))
  ordinaryShell.querySelector('.oe-done').dispatchEvent(new TestEvent('click'))
  assert.equal(
    ordinaryCommit,
    '| A | b |\n| --- | --- |\n| c | d |\n',
    'editing one cell changes only that line and preserves the separator row'
  )

  const escapeEditor = mountTableEditor(ordinarySource)
  const escapeParent = document.createElement('div')
  escapeParent.append(escapeEditor.element)
  let bubbledCellEscapes = 0
  escapeParent.addEventListener('keydown', () => { bubbledCellEscapes += 1 })
  const escapeCell = escapeEditor.element.querySelector('.tge')?.querySelector('textarea')
  assert(escapeCell, 'the Escape routing probe mounts a table cell')
  escapeCell.focus()
  escapeCell.dispatchEvent(new TestEvent('keydown', {
    key: 'Escape',
    bubbles: true,
  }))
  assert.equal(
    bubbledCellEscapes,
    0,
    'Escape from a focused table cell is consumed locally before the shell leave handler'
  )
  assert.equal(
    document.activeElement,
    escapeEditor.element,
    'the first focused-cell Escape deterministically enters table browse mode'
  )
  escapeEditor.destroy?.()

  const source = '| a | b |\n|-|-|\n| 1 | 2 |\n'
  const documentSource = `intro\n\n${source}\noutro\n`
  const [block] = detectObjectBlocks(documentSource)
  assert.equal(block?.kind, 'gfm-table', 'the legal short-separator table is detected as an object')
  assert.equal(block?.source, source, 'detection preserves the complete table source')
  let committedDocument = null
  const shell = mountObjectEditor(block, {
    commit: (next) => {
      const replacement = objectEditorReplacement(block, next)
      const refusal = objectEditorCommitRefusal(block, documentSource, replacement, next)
      if (refusal) return { ok: false, reason: refusal }
      committedDocument =
        `${documentSource.slice(0, block.from)}${replacement}${documentSource.slice(block.to)}`
      return { ok: true }
    },
  })
  assert(shell, 'the detected GFM table mounts an editor shell')
  assert(
    shell.querySelector('.tge-wrap'),
    'a legal short-separator GFM table mounts the visual grid'
  )
  const shortCell = shell.querySelector('.tge')
    ?.querySelectorAll('textarea')
    .find((area) => area.dataset.row === '0' && area.dataset.column === '0')
  assert(shortCell, 'the short-separator grid exposes cell (0,0)')
  shortCell.value = 'aX'
  shortCell.dispatchEvent(new TestEvent('input'))
  shell.querySelector('.oe-done').dispatchEvent(new TestEvent('click'))
  assert.equal(
    committedDocument,
    'intro\n\n| aX | b |\n|-|-|\n| 1 | 2 |\n\noutro\n',
    'typing and committing the grid preserves the legal short separator and every byte outside it'
  )

  const spacedShortSource = '| a | b |\n| - | - |\n| 1 | 2 |\n'
  const spacedShortEditor = mountTableEditor(spacedShortSource)
  assert(spacedShortEditor, 'the spaced one-dash separator mounts the visual grid')
  assert.equal(
    spacedShortEditor.serialise(),
    spacedShortSource,
    'the spaced one-dash separator round-trips byte-for-byte through the grid'
  )
  spacedShortEditor.destroy?.()

  const raggedSource = '| a | b |\n| - | - |\n| short |\n| x | y | overflow |\n'
  const raggedEditor = mountTableEditor(raggedSource)
  assert(raggedEditor, 'a ragged GFM table mounts the visual grid')
  assert(
    raggedEditor.serialise().includes('| x | y | overflow |'),
    'the mounted ragged grid keeps its overflow cell'
  )
  raggedEditor.destroy?.()

  const unparseableSource = '| a | b |\n| :: | -- |\n| c | d |\n'
  assert.equal(
    mountTableEditor(unparseableSource),
    null,
    'the table editor never fabricates a grid for content it cannot parse'
  )
  const [unparseableBlock] = detectObjectBlocks(unparseableSource)
  assert.equal(unparseableBlock?.kind, 'gfm-table', 'the compiler-mirroring detector keeps the block')
  const unparseableShell = mountObjectEditor(
    unparseableBlock,
    { commit: () => ({ ok: true }) }
  )
  assert.equal(
    unparseableShell.querySelector('.tge-wrap'),
    null,
    'a genuinely unparseable detected table mounts markup-only'
  )
  assert.equal(
    unparseableShell.querySelector('.oe-markup')?.value,
    unparseableSource.trimEnd(),
    'the markup-only fallback retains every unparseable byte'
  )

  const tableEntry = LAYOUTS.find((entry) => entry.name === 'table')
  const originalEditor = tableEntry.object.editor
  try {
    tableEntry.object.editor = 'outline'
    const triggerSource = '- Root\n  - Branch\n'
    const registryShell = mountObjectEditor(
      {
        kind: 'trigger-table',
        from: 0,
        to: triggerSource.length,
        source: triggerSource,
        triggerLine: 1,
      },
      { commit: () => ({ ok: true }) }
    )
    assert(
      registryShell.querySelector('.oe-outline'),
      'the registry editor declaration selects the object editor'
    )
    registryShell.__twCommit?.()
  } finally {
    tableEntry.object.editor = originalEditor
  }
} finally {
  dom.restore()
}

console.log('test:table-editor OK')
