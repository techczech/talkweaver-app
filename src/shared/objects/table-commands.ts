import type { TableHeaders } from '../../../compiler/scripts/lib/table-markup.mjs'
import type { TableEdit } from './table-edits.ts'

export type TableSetting = { type: 'headers'; value: TableHeaders } | { type: 'empty'; value: 'dash' | 'blank' }
export type TableAction = TableEdit | TableSetting | { type: 'picker' }

export const TABLE_ACTIONS = {
  'table-headers-row': ['Table headers: Top row', { type: 'headers', value: 'row' }],
  'table-headers-column': ['Table headers: First column', { type: 'headers', value: 'column' }],
  'table-headers-both': ['Table headers: Both', { type: 'headers', value: 'both' }],
  'table-headers-none': ['Table headers: None', { type: 'headers', value: 'none' }],
  'table-empty-dash': ['Empty cells: Dash', { type: 'empty', value: 'dash' }],
  'table-empty-blank': ['Empty cells: Blank', { type: 'empty', value: 'blank' }],
  'table-cell-icon': ['Insert icon in table cell…', { type: 'picker' }],
  'table-cell-tick': ['Tick', { type: 'icon', key: 'check' }],
  'table-cell-cross': ['Cross', { type: 'icon', key: 'x' }],
  'table-cell-bold': ['Bold table cell', { type: 'format', style: 'bold' }],
  'table-cell-italic': ['Italic table cell', { type: 'format', style: 'italic' }],
  'table-cell-highlight': ['Highlight table cell', { type: 'format', style: 'highlight' }],
  'table-align-left': ['Align table column left', { type: 'align', alignment: 'left' }],
  'table-align-centre': ['Centre table column', { type: 'align', alignment: 'center' }],
  'table-align-right': ['Align table column right', { type: 'align', alignment: 'right' }],
  'table-shade-cell': ['Shade table cell', { type: 'shade', scope: 'cell' }],
  'table-shade-row': ['Shade table row', { type: 'shade', scope: 'row' }],
  'table-shade-column': ['Shade table column', { type: 'shade', scope: 'column' }],
  'table-row-insert-above': ['Insert table row above', { type: 'row', action: 'insert', before: true }],
  'table-row-insert-below': ['Insert table row below', { type: 'row', action: 'insert' }],
  'table-row-move-up': ['Move table row up', { type: 'row', action: 'move', delta: -1 }],
  'table-row-move-down': ['Move table row down', { type: 'row', action: 'move', delta: 1 }],
  'table-row-delete': ['Delete table row…', { type: 'row', action: 'delete' }],
  'table-column-insert-left': ['Insert table column left', { type: 'column', action: 'insert', before: true }],
  'table-column-insert-right': ['Insert table column right', { type: 'column', action: 'insert' }],
  'table-column-move-left': ['Move table column left', { type: 'column', action: 'move', delta: -1 }],
  'table-column-move-right': ['Move table column right', { type: 'column', action: 'move', delta: 1 }],
  'table-column-delete': ['Delete table column…', { type: 'column', action: 'delete' }],
} as const satisfies Record<string, readonly [string, TableAction]>

export type TableCommandId = keyof typeof TABLE_ACTIONS
export const TABLE_COMMAND_IDS = Object.keys(TABLE_ACTIONS) as TableCommandId[]
