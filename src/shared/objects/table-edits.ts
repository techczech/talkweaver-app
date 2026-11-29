import { setLayoutOptions, type SlideRef } from '../layout-verbs.ts'
import type { TableSetting } from './table-commands.ts'
import { tableCellParts, tableIconKey, type ResolveLegacyTableIcon, type TableCellToken } from '../../../compiler/scripts/lib/table-markup.mjs'
import { tableNumericColumns } from '../../../compiler/scripts/lib/06-table-renderer.mjs'
import { protectInlineSegments } from '../../../compiler/scripts/lib/00-inline-protection.mjs'
import type { TableAlignment, TableModel } from './object-markup.ts'

export type TableCell = { row: number; column: number }
export type TableFormat = 'bold' | 'italic' | 'highlight'
export type TableShade = 'cell' | 'row' | 'column'
type AxisEdit = { action: 'insert'; before?: boolean } | { action: 'move'; delta: -1 | 1 } | { action: 'delete' }
export type TableEdit =
  | ({ type: 'row' | 'column' } & AxisEdit)
  | { type: 'align'; alignment: TableAlignment }
  | { type: 'format'; style: TableFormat }
  | { type: 'shade'; scope: TableShade }
  | { type: 'icon'; key: string | null }

function move<T>(items: T[], from: number, to: number): T[] {
  const next = [...items]
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}

function editAxis(table: TableModel, at: TableCell, edit: AxisEdit & { type: 'row' | 'column' }, topHeader: boolean): TableModel {
  const column = edit.type === 'column'
  const index = column ? at.column : at.row
  const size = column ? table.alignments.length : table.cells.length
  const first = !column && topHeader ? 1 : 0
  const target = edit.action === 'move' ? index + edit.delta : index + (edit.action === 'insert' && !edit.before ? 1 : 0)
  if (edit.action === 'move' && (index < first || target < first || target >= size)) return table
  if (edit.action === 'insert' && target < first) return table
  if (edit.action === 'delete' && (index < first || size <= 1)) return table
  const change = <T>(items: T[], inserted: T): T[] => {
    if (edit.action === 'move') return move(items, index, target)
    if (edit.action === 'delete') return items.filter((_item, position) => position !== index)
    return [...items.slice(0, target), inserted, ...items.slice(target)]
  }
  if (!column) {
    const cells = change(table.cells, Array(table.alignments.length).fill(''))
    if (edit.action === 'delete') {
      const hasColumnMark = (cell = '') => tableCellParts(cell).tokens.some(token => token.shade === 'column')
      const keepAt = Math.min(index, cells.length - 1)
      cells[keepAt] = cells[keepAt].map((cell, atColumn) => hasColumnMark(table.cells[index][atColumn]) &&
        !cells.some(row => hasColumnMark(row[atColumn])) ? [cell, '{mark=column}'].filter(Boolean).join(' ') : cell)
    }
    return { ...table, cells }
  }
  return {
    ...table,
    cells: table.cells.map(row => change(row, '')),
    alignments: change(table.alignments, 'left'),
    separatorLine: undefined,
    separatorCells: table.separatorCells && change(table.separatorCells, undefined),
    separatorAlignments: table.separatorAlignments && change(table.separatorAlignments, undefined),
  }
}

function withoutToken(value: string, tokens: TableCellToken[]): string {
  for (const { from, to } of tokens.reverse()) {
    const before = value.slice(0, from)
    const after = value.slice(to)
    value = /\s$/.test(before) && /^\s/.test(after) ? before + after.trimStart() : before + after
  }
  return value.trim()
}

const emphasis = [
  ['highlight', '=='],
  ['bold', '**'],
  ['italic', '_'],
] as const

function readEmphasis(text: string) {
  const { masked, restore } = protectInlineSegments(text)
  let inner = masked
  const styles = new Set<TableFormat>()
  const markers = [...emphasis, ['italic', '*'] as const, ['bold', '__'] as const]
  while (true) {
    const wrapper = markers.find(([, mark]) => inner.length > 2 * mark.length && inner.startsWith(mark) && inner.endsWith(mark)
      && inner.indexOf(mark, mark.length) === inner.length - mark.length)
    if (!wrapper) break
    const [wrappedStyle, mark] = wrapper
    styles.add(wrappedStyle)
    inner = inner.slice(mark.length, -mark.length)
  }
  return { inner, styles, restore }
}

export function tableCellFormats(value: string): ReadonlySet<TableFormat> {
  return readEmphasis(tableCellParts(value).text).styles
}

function formatCell(value: string, style: TableFormat, resolveLegacyIcon?: ResolveLegacyTableIcon): string | null {
  const { text, tokens } = tableCellParts(value, resolveLegacyIcon)
  if (!text) return value
  const { inner: unwrapped, styles, restore } = readEmphasis(text)
  let inner = unwrapped
  if (/\*|==|(?:^|[^\w])_(?=\S)/.test(inner)) return null
  if (styles.has(style)) styles.delete(style)
  else styles.add(style)
  if (styles.has('bold') && styles.has('italic') && inner.includes('_')) return null
  if (styles.has('highlight') && /[=\n]/.test(inner)) return null
  for (const [kind, mark] of [...emphasis].reverse()) {
    if (styles.has(kind)) {
      const marker = kind === 'italic' && !styles.has('bold') ? '*' : mark
      inner = marker + inner + marker
    }
  }
  return [
    ...tokens.filter(token => token.icon).map(token => token.legacy ? `{icon=${token.icon}}` : token.raw),
    restore(inner),
    ...tokens.filter(token => token.shade).map(token => token.raw),
  ].join(' ')
}

/** One immutable edit. A refused or redundant edit returns the original model. */
export function editTable(table: TableModel, at: TableCell, edit: TableEdit, options: {
  topHeader?: boolean
  onRefusal?: (reason: string) => void
  resolveLegacyIcon?: ResolveLegacyTableIcon
} = {}): TableModel {
  const { row, column } = at
  const { resolveLegacyIcon } = options
  if (table.cells[row]?.[column] === undefined || !table.alignments[column]) return table
  if (edit.type === 'row' || edit.type === 'column') return editAxis(table, at, edit, options.topHeader ?? false)
  if (edit.type === 'align') {
    const legacyRows = resolveLegacyIcon ? table.cells.map(cells => cells.map(cell => tableCellParts(cell, resolveLegacyIcon))) : null
    const alignments: TableAlignment[] = legacyRows
      ? tableNumericColumns(legacyRows.slice(1).map(cells => cells.map(cell => cell.text)), table.alignments.length)
        .map(numeric => numeric ? 'right' : 'left')
      : [...table.alignments]
    if (alignments[column] === edit.alignment) return table
    alignments[column] = edit.alignment
    // A pipe table has no list-item shorthand. Preserve each icon as an explicit table token.
    const cells = legacyRows ? table.cells.map((cells, r) => cells.map((value, c) => {
      const token = legacyRows[r][c].tokens.find(token => token.legacy)
      if (!token) return value
      const before = value.slice(0, token.from)
      return before.trimEnd() + (before ? ' ' : '') + `{icon=${token.icon}}` + value.slice(token.to)
    })) : table.cells
    return { ...table, cells, alignments, separatorLine: undefined }
  }
  const value = table.cells[row][column]
  const updateCell = (next: string) => value === next ? table : {
    ...table, cells: table.cells.map((cells, r) => r === row ? cells.map((cell, c) => c === column ? next : cell) : cells),
  }
  if (edit.type === 'icon') {
    if (edit.key !== null && !tableIconKey.test(edit.key)) return table
    const rest = withoutToken(value, tableCellParts(value, resolveLegacyIcon).tokens.filter(token => token.icon))
    return updateCell(edit.key === null ? rest : [`{icon=${edit.key}}`, rest].filter(Boolean).join(' '))
  }
  if (edit.type === 'format') {
    const formatted = formatCell(value, edit.style, resolveLegacyIcon)
    if (formatted !== null) return updateCell(formatted)
    options.onRefusal?.('This cell already contains formatting or characters this command cannot wrap safely. Edit it in Markup.')
    return table
  }
  if (edit.type !== 'shade') return table
  const inScope = (r: number, c: number) => edit.scope === 'row' ? r === row
    : edit.scope === 'column' ? c === column : r === row && c === column
  const shaded = table.cells.some((cells, r) => cells.some((cell, c) =>
    inScope(r, c) && tableCellParts(cell).tokens.some(token => token.shade === edit.scope)))
  if (shaded) {
    return { ...table, cells: table.cells.map((cells, r) => cells.map((cell, c) => inScope(r, c)
      ? withoutToken(cell, tableCellParts(cell).tokens.filter(token => token.shade === edit.scope)) : cell)) }
  }
  const mark = edit.scope === 'cell' ? '{mark}' : `{mark=${edit.scope}}`
  return updateCell([value, mark].filter(Boolean).join(' '))
}

export function moveColumn(table: TableModel, column: number, delta: -1 | 1): TableModel {
  return editTable(table, { row: 0, column }, { type: 'column', action: 'move', delta })
}

export function moveRow(table: TableModel, row: number, delta: -1 | 1): TableModel {
  return editTable(table, { row, column: 0 }, { type: 'row', action: 'move', delta }, { topHeader: true })
}

export function setTableSetting(outline: string, slide: SlideRef, setting: TableSetting): string {
  const { type, value } = setting
  return setLayoutOptions(outline, slide, [{
    group: type,
    token: value === 'dash' ? '' : `${type}=${value}`,
  }], 'table').outline
}
