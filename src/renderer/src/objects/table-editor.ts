import { tableCellParts, tableHasTopHeader, tableStyle, type TableStyle } from '../../../../compiler/scripts/lib/table-markup.mjs'
import {
  parseTable,
  type TableAlignment,
  serialiseTableChange,
} from '../../../shared/objects/object-markup.ts'
import { parseTablePaste } from '../../../shared/objects/insert-objects.ts'
import type { TableCommandId } from '../../../shared/objects/table-commands.ts'
import { tableToolbar } from './table-toolbar.ts'
import type { MountedEditor } from './shell.ts'
import { loadTableLegacyIcons, paintEditableTable } from './table-preview.ts'

import { editTable, moveColumn, moveRow, tableCellFormats, type TableEdit, type TableShade } from '../../../shared/objects/table-edits.ts'
export { moveColumn, moveRow }

export function mountTableEditor(
  source: string,
  style: TableStyle = tableStyle(),
  nested = false,
  runCommand?: (id: TableCommandId) => void
): MountedEditor | null {
  const parsed = parseTable(source)
  if (!parsed) return null
  let model = parsed
  const topHeader = tableHasTopHeader(style)
  let browse = false
  let current = { row: 0, column: 0 }
  const host = document.createElement('div')
  host.className = 'tge-wrap'
  const message = document.createElement('div')
  message.className = 'oe-parse-note tge-message'
  message.role = 'status'
  const showMessage = (reason = ''): void => {
    message.textContent = reason
    message.hidden = !reason
  }
  showMessage()
  const toolbar = runCommand && tableToolbar(style.headers, id => {
    showMessage()
    runCommand(id)
  })
  const updateSelection = (): void => {
    host.querySelector('.tge .sel')?.classList.remove('sel')
    const { row, column } = current
    const selected = cellArea(row, column)?.parentElement?.parentElement
    selected?.classList.add('sel')
    if (!toolbar) return
    const value = model.cells[row]?.[column] ?? ''
    const formats = tableCellFormats(value)
    toolbar.setPressed('table-cell-bold', formats.has('bold'))
    toolbar.setPressed('table-cell-italic', formats.has('italic'))
    toolbar.setPressed('table-cell-highlight', formats.has('highlight'))
    const { tokens } = tableCellParts(value)
    const icon = tokens.find(token => token.icon)?.icon
    toolbar.setPressed('table-cell-tick', icon === 'check' || icon === 'lucide:check')
    toolbar.setPressed('table-cell-cross', icon === 'x' || icon === 'lucide:x')
    const shades: TableShade[] = []
    if (tokens.some(token => token.shade === 'cell')) shades.push('cell')
    if (model.cells[row].some(text => tableCellParts(text).tokens.some(token => token.shade === 'row'))) shades.push('row')
    if (model.cells.some(cells => tableCellParts(cells[column]).tokens.some(token => token.shade === 'column'))) shades.push('column')
    const alignments: TableAlignment[] = ['left', 'center', 'right']
    const paintedAlignment = alignments.find(alignment => selected?.classList.contains(`table-align-${alignment}`))
    toolbar.showCellState(paintedAlignment ?? model.alignments[column], shades)
  }
  const sizeTextareas = (): void => {
    host.querySelectorAll<HTMLTextAreaElement>('.tge textarea').forEach((area) => {
      area.style.height = 'auto'
      area.style.height = `${area.scrollHeight}px`
    })
  }
  const resizeObserver = new ResizeObserver(sizeTextareas)
  const cellArea = (row: number, column: number) => host.querySelector<HTMLTextAreaElement>(
    `textarea[data-row="${row}"][data-column="${column}"]`
  )
  const focusCell = (row: number, column: number): void => cellArea(row, column)?.focus()
  const onCellKey = (event: KeyboardEvent, row: number, column: number): void => {
    if (event.key === 'Escape') {
      // The focused cell owns stage one. Letting this key bubble made the outer shell race the
      // table's browse flag and occasionally treat the first Escape as the leave-and-commit stage.
      event.preventDefault()
      event.stopPropagation()
      enterBrowse()
      return
    }
    const modMove = event.shiftKey && event.metaKey
    if (modMove && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      const delta = event.key === 'ArrowLeft' ? -1 : 1
      model = moveColumn(model, column, delta)
      current.column = Math.max(0, Math.min(model.alignments.length - 1, column + delta))
      render()
      focusCell(row, current.column)
      return
    }
    if (modMove && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      const delta = event.key === 'ArrowUp' ? -1 : 1
      const next = editTable(model, { row, column }, { type: 'row', action: 'move', delta }, { topHeader })
      if (next === model) return
      model = next
      current.row = row + delta
      render()
      focusCell(current.row, column)
      return
    }
    if (event.key === 'Tab') {
      event.preventDefault()
      let index = row * model.alignments.length + column + (event.shiftKey ? -1 : 1)
      if (index < 0 && toolbar) {
        toolbar.focusLast()
        return
      }
      if (index >= model.cells.length * model.alignments.length) {
        model.cells.push(Array(model.alignments.length).fill(''))
        render()
      }
      index = Math.max(0, index)
      focusCell(Math.floor(index / model.alignments.length), index % model.alignments.length)
    }
  }
  let paintRevision = 0
  const paint = (grid: HTMLTableElement): void => {
    const revision = ++paintRevision
    paintEditableTable({
      type: 'table', style, header: model.cells[0], rows: model.cells.slice(1),
      alignments: nested ? undefined : model.alignments, legacyList: nested,
    }, painted => {
      if (revision !== paintRevision) return
      grid.className = `tge ${painted.className.replace('slide-table', '').trim()}`
      for (const [row, sourceRow] of [...painted.rows].entries()) {
        for (const [column, source] of [...sourceRow.cells].entries()) {
          const target = grid.rows[row]?.cells[column]
          const preview = target?.querySelector('.tge-cell-preview')
          if (!target || !preview) continue
          const selected = target.classList.contains('sel')
          target.className = source.className
          target.classList.toggle('sel', selected)
          if (source.scope) target.scope = source.scope
          preview.replaceChildren(...source.childNodes)
        }
      }
      updateSelection()
    })
  }

  const render = (): void => {
    host.replaceChildren()
    if (toolbar) host.append(toolbar.element)
    host.append(message)
    const table = document.createElement('table')
    table.className = 'tge'
    const head = topHeader ? document.createElement('thead') : null
    const body = document.createElement('tbody')
    if (head) table.append(head)
    table.append(body)
    model.cells.forEach((row, rowIndex) => {
      const tr = document.createElement('tr')
      const section = rowIndex === 0 && head ? head : body
      section.append(tr)
      row.forEach((value, columnIndex) => {
        const header = (topHeader && rowIndex === 0) || (columnIndex === 0 && (style.headers === 'column' || style.headers === 'both'))
        const cell = header
          ? document.createElement('th')
          : document.createElement('td')
        const area = document.createElement('textarea')
        area.rows = 1
        area.value = value
        area.dataset.row = String(rowIndex)
        area.dataset.column = String(columnIndex)
        area.setAttribute('aria-label', `Row ${rowIndex + 1}, column ${columnIndex + 1}`)
        if (browse && rowIndex === current.row && columnIndex === current.column) area.tabIndex = -1
        let beforeTyping = value
        area.addEventListener('focus', () => {
          beforeTyping = area.value
          if (current.row !== rowIndex || current.column !== columnIndex) showMessage()
          current = { row: rowIndex, column: columnIndex }
          browse = false
          updateSelection()
        })
        area.addEventListener('input', () => {
          showMessage()
          model.cells[rowIndex][columnIndex] = area.value
          updateSelection()
          sizeTextareas()
        })
        area.addEventListener('blur', () => {
          if (beforeTyping !== area.value) paint(table)
        })
        area.addEventListener('paste', (event) => {
          const text = event.clipboardData?.getData('text/plain') ?? ''
          if (!text.includes('\t') && !parseTable(text)) return
          event.preventDefault()
          const pasted = parseTablePaste(text)
          const rows = Math.max(model.cells.length, rowIndex + pasted.length)
          const columns = Math.max(
            model.alignments.length,
            columnIndex + Math.max(...pasted.map((item) => item.length))
          )
          while (model.cells.length < rows) {
            model.cells.push(Array(model.alignments.length).fill(''))
          }
          while (model.alignments.length < columns) {
            model.alignments.push('left')
            model.cells.forEach((item) => item.push(''))
            model.separatorLine = undefined
            model.separatorCells?.push(undefined)
            model.separatorAlignments?.push(undefined)
          }
          pasted.forEach((pasteRow, pasteRowIndex) => {
            pasteRow.forEach((cellValue, pasteColumnIndex) => {
              model.cells[rowIndex + pasteRowIndex][columnIndex + pasteColumnIndex] = cellValue
            })
          })
          render()
          focusCell(rowIndex, columnIndex)
        })
        area.addEventListener('keydown', (event) => onCellKey(event, rowIndex, columnIndex))
        const content = document.createElement('div')
        content.className = 'tge-cell'
        const preview = document.createElement('div')
        preview.className = 'tge-cell-preview'
        preview.setAttribute('aria-hidden', 'true')
        content.append(preview, area)
        cell.append(content)
        tr.append(cell)
      })
    })
    host.append(table)
    paint(table)
    updateSelection()
    queueMicrotask(sizeTextareas)
    const add = document.createElement('div')
    add.className = 'addbar'
    const row = document.createElement('button')
    row.textContent = '+ row'
    row.onclick = () => {
      model.cells.push(Array(model.alignments.length).fill(''))
      render()
      focusCell(model.cells.length - 1, 0)
    }
    const column = document.createElement('button')
    column.textContent = '+ column'
    column.onclick = () => {
      model.alignments.push('left')
      model.cells.forEach((item) => item.push(''))
      model.separatorLine = undefined
      model.separatorCells?.push(undefined)
      model.separatorAlignments?.push(undefined)
      render()
      focusCell(0, model.alignments.length - 1)
    }
    add.append(row, column)
    host.append(add)
  }
  const enterBrowse = (): boolean => {
    if (browse) return false
    browse = true
    render()
    host.focus()
    return true
  }
  host.tabIndex = 0
  resizeObserver.observe(host)
  host.addEventListener('keydown', (event) => {
    if (!browse || event.target !== host) return
    const delta = event.key === 'ArrowLeft'
      ? [0, -1]
      : event.key === 'ArrowRight'
        ? [0, 1]
        : event.key === 'ArrowUp'
          ? [-1, 0]
          : event.key === 'ArrowDown'
            ? [1, 0]
            : null
    if (delta) {
      event.preventDefault()
      current = {
        row: Math.max(0, Math.min(model.cells.length - 1, current.row + delta[0])),
        column: Math.max(0, Math.min(model.alignments.length - 1, current.column + delta[1])),
      }
      render()
      host.focus()
    } else if (
      event.key === 'Enter'
      || (event.key.length === 1 && !event.metaKey && !event.ctrlKey)
    ) {
      event.preventDefault()
      browse = false
      render()
      focusCell(current.row, current.column)
      if (event.key.length === 1) document.execCommand('insertText', false, event.key)
    }
  })
  render()
  return {
    element: host,
    serialise: () => serialiseTableChange(source, model),
    focus: () => focusCell(0, 0),
    onEscape: enterBrowse,
    tableGrid: {
      state: () => {
        const { row, column } = current
        const area = cellArea(row, column)
        const value = model.cells[row]?.[column] ?? ''
        const icon = tableCellParts(value).tokens.find(token => token.icon)?.icon ?? null
        const pending = nested && !icon ? loadTableLegacyIcons([value]) : null
        return {
          cell: { ...current }, anchor: (area ?? host).getBoundingClientRect(), icon,
          pendingIcon: pending?.then(resolve => tableCellParts(value, resolve).tokens.find(token => token.icon)?.icon ?? null),
        }
      },
      prepareLegacyIcons: nested ? edit => {
        if (edit.type === 'align') return loadTableLegacyIcons(model.cells.flat())
        return edit.type === 'format' || edit.type === 'icon'
          ? loadTableLegacyIcons([model.cells[current.row][current.column]]) : null
      } : undefined,
      edit: (edit: TableEdit, resolveLegacyIcon) => {
        showMessage()
        const before = model
        const next = editTable(model, current, edit, {
          topHeader,
          resolveLegacyIcon,
          onRefusal: showMessage
        })
        if (next === before) {
          if (edit.type === 'row' || edit.type === 'column') {
            showMessage(`This ${edit.type} cannot be ${edit.action === 'move' ? 'moved' : edit.action === 'delete' ? 'deleted' : 'inserted here'}. Choose a different ${edit.type}.`)
          }
          return null
        }
        const cell = { ...current }
        if (edit.type === 'row' || edit.type === 'column') {
          if (edit.action === 'move') cell[edit.type] += edit.delta
          if (edit.action === 'insert' && !edit.before) cell[edit.type] += 1
        }
        cell.row = Math.min(cell.row, next.cells.length - 1)
        cell.column = Math.min(cell.column, next.alignments.length - 1)
        return {
          cell,
          apply: () => { model = next },
          restore: () => { model = before; render(); focusCell(current.row, current.column) },
        }
      },
      focus: ({ row, column }) => focusCell(Math.min(row, model.cells.length - 1), Math.min(column, model.alignments.length - 1)),
    },
    destroy: () => {
      paintRevision += 1
      resizeObserver.disconnect()
    },
  }
}
