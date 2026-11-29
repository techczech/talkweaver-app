import type { ResolveLegacyTableIcon, TableStyle } from './table-markup.mjs'

export type TableBlock = {
  type: 'table'
  header: string[]
  rows: string[][]
  alignments?: ('left' | 'center' | 'right')[]
  numericCols?: boolean[]
  style?: TableStyle
  legacyList?: boolean
}
export function renderTableBlock(block: TableBlock, drawIcon?: (key: string) => string, resolveLegacyIcon?: ResolveLegacyTableIcon): string
export function tableFromColumns(header: string[], columns: string[][]): TableBlock
export function tableNumericColumns(rows: string[][], width: number): boolean[]
