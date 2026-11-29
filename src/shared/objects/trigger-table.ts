import type { TableModel } from './object-markup.ts'
import { tableFromColumns } from '../../../compiler/scripts/lib/06-table-renderer.mjs'

type Column = { header: string; children: string[] }

function listItem(line: string): { depth: number; text: string } | null {
  const match = /^(\s*)(?:[-*]|\d+[.)])\s+(.*)$/.exec(line.replace(/\r$/, ''))
  if (!match) return null
  const spaces = match[1].replace(/\t/g, '  ').length
  if (spaces % 2 !== 0) return null
  return { depth: spaces / 2, text: match[2].replace(/<br\s*\/?>/gi, '\n').trim() }
}

/**
 * Parse the compiler's trigger-table list form. Depth-zero items are column headers and their
 * direct children become cells down that column. Deeper trees fail closed: a grid cannot preserve
 * that hierarchy without dropping information.
 */
export function parseTriggerTable(listSource: string): TableModel | null {
  const columns: Column[] = []
  for (const line of listSource.trimEnd().split('\n')) {
    const item = listItem(line)
    if (!item) return null
    if (item.depth === 0) {
      columns.push({ header: item.text, children: [] })
    } else if (item.depth === 1 && columns.length > 0) {
      columns.at(-1)?.children.push(item.text)
    } else {
      return null
    }
  }
  if (columns.length === 0) return null
  const { header, rows, numericCols } = tableFromColumns(columns.map(column => column.header), columns.map(column => column.children))
  return {
    cells: [header, ...rows],
    alignments: columns.map((_column, index) => numericCols?.[index] ? 'right' : 'left'),
  }
}

/**
 * The first column records the row count, including trailing empty rows. Other short columns
 * keep the compact form. A blank list entry is written as the table's existing break token.
 */
export function serialiseTriggerTable(table: TableModel, original?: string): string {
  const width = table.cells[0]?.length ?? table.alignments.length
  const lines: string[] = []
  const encode = (value: string) => value ? value.replace(/\r?\n/g, '<br>') : '<br>'
  const prior = original !== undefined ? parseTriggerTable(original) : null
  if (original !== undefined && prior?.cells.length === table.cells.length && prior.alignments.length === width) {
    let column = -1
    let row = 0
    let patched = 0
    const changed = table.cells.reduce((count, cells, r) => count + cells.filter((cell, c) => cell !== prior.cells[r][c]).length, 0)
    const existing = original.split('\n').map(line => {
      const item = listItem(line)
      if (!item) return line
      if (item.depth === 0) { column += 1; row = 0 }
      else row += 1
      const value = table.cells[row]?.[column]
      if (value === undefined || value === item.text) return line
      patched += 1
      return line.replace(/^(\s*(?:[-*]|\d+[.)])[^\S\r\n]+).*?([^\S\r\n]*\r?)$/,
        (_match, prefix, suffix) => prefix + encode(value) + suffix)
    })
    if (patched === changed) return existing.join('\n')
  }
  for (let column = 0; column < width; column += 1) {
    lines.push(`- ${encode(table.cells[0]?.[column] ?? '')}`)
    let last = table.cells.length - 1
    while (column > 0 && last > 0 && !(table.cells[last]?.[column] ?? '').trim()) last -= 1
    for (let row = 1; row <= last; row += 1) {
      lines.push(`  - ${encode(table.cells[row]?.[column] ?? '')}`)
    }
  }
  return lines.join('\n')
}
