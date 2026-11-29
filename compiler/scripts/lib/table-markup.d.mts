export type TableHeaders = 'row' | 'column' | 'both' | 'none'
export type TableStyle = {
  headers: TableHeaders
  columnRules: boolean
  rowBands: boolean
  blankEmpty: boolean
}
export function tableStyle(attrs?: Record<string, unknown>): TableStyle
export function tableHasTopHeader(style: TableStyle): boolean
export function splitTableRow(line: string): string[]
export function tableColumnAlignment(value?: string, fallback?: 'left' | 'center' | 'right'): 'left' | 'center' | 'right'
export const tableIconKey: RegExp
export type ResolveLegacyTableIcon = (key: string) => string | null
export type TableCellToken = { from: number; to: number; raw: string; icon: string | null; shade: string | null; legacy: boolean }
export function tableCellParts(source: string, resolveLegacyIcon?: ResolveLegacyTableIcon): { text: string; tokens: TableCellToken[] }
