import { TABLE_ACTIONS, type TableCommandId } from '../../../shared/objects/table-commands.ts'
import type { TableAlignment } from '../../../shared/objects/object-markup.ts'
import type { TableShade } from '../../../shared/objects/table-edits.ts'
import type { TableHeaders } from '../../../../compiler/scripts/lib/table-markup.mjs'

type Choice = readonly [id: TableCommandId, label: string]

const headers: Choice[] = [
  ['table-headers-row', 'Top row'],
  ['table-headers-column', 'First column'],
  ['table-headers-both', 'Both'],
  ['table-headers-none', 'None'],
]

const rowActions: Choice[] = [
  ['table-row-insert-above', 'Insert above'],
  ['table-row-insert-below', 'Insert below'],
  ['table-row-move-up', 'Move up'],
  ['table-row-move-down', 'Move down'],
  ['table-row-delete', 'Delete row…'],
]

const columnActions: Choice[] = [
  ['table-column-insert-left', 'Insert left'],
  ['table-column-insert-right', 'Insert right'],
  ['table-column-move-left', 'Move left'],
  ['table-column-move-right', 'Move right'],
  ['table-column-delete', 'Delete column…'],
]

const alignment: Choice[] = [
  ['table-align-left', 'Left'],
  ['table-align-centre', 'Centre'],
  ['table-align-right', 'Right'],
]

const shading: Choice[] = [
  ['table-shade-cell', 'Cell'],
  ['table-shade-row', 'Row'],
  ['table-shade-column', 'Column'],
]

export function tableToolbar(mode: TableHeaders, run: (id: TableCommandId) => void) {
  const element = document.createElement('div')
  element.className = 'tge-toolbar'
  element.role = 'group'
  element.setAttribute('aria-label', 'Table editing')
  const buttons = new Map<TableCommandId, HTMLButtonElement>()

  function line(label: string) {
    const row = document.createElement('div')
    row.className = 'tge-toolbar-line'
    row.role = 'group'
    row.setAttribute('aria-label', label)
    const title = document.createElement('span')
    title.className = 'tge-toolbar-label'
    title.textContent = label
    const controls = document.createElement('div')
    controls.className = 'tge-toolbar-controls'
    row.append(title, controls)
    element.append(row)
    return controls
  }

  function group(label: string, choices: Choice[], labelled = false) {
    const container = document.createElement('div')
    container.className = 'tge-toolbar-group'
    container.role = 'group'
    container.setAttribute('aria-label', label)
    if (labelled) {
      const title = document.createElement('span')
      title.textContent = label
      container.append(title)
    }
    for (const [id, text] of choices) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = text
      button.title = TABLE_ACTIONS[id][0]
      button.addEventListener('click', () => run(id))
      buttons.set(id, button)
      container.append(button)
    }
    return container
  }

  function menu(label: string, choices: Choice[], state?: 'radio' | 'checkbox') {
    const trigger = document.createElement('button')
    trigger.type = 'button'
    trigger.className = 'tge-toolbar-menu'
    trigger.textContent = label
    trigger.setAttribute('aria-haspopup', 'menu')
    trigger.setAttribute('aria-expanded', 'false')
    const popup = document.createElement('div')
    popup.className = 'tge-toolbar-popup'
    popup.setAttribute('popover', 'auto')
    popup.role = 'menu'
    popup.setAttribute('aria-label', label)
    trigger.popoverTargetElement = popup
    const items = choices.map(([id, text]) => {
      const item = document.createElement('button')
      item.type = 'button'
      item.tabIndex = -1
      item.role = state ? `menuitem${state}` : 'menuitem'
      item.textContent = text
      item.addEventListener('click', () => {
        popup.hidePopover()
        run(id)
      })
      popup.append(item)
      return item
    })
    popup.addEventListener('beforetoggle', event => {
      const opening = (event as ToggleEvent).newState === 'open'
      trigger.setAttribute('aria-expanded', String(opening))
      if (!opening) return
      const rect = trigger.getBoundingClientRect()
      popup.style.setProperty('--tge-popup-left', `${rect.left}px`)
      const below = window.innerHeight - rect.bottom
      const above = rect.top
      const opensAbove = below < 180 && above > below
      popup.style.setProperty('--tge-popup-room', `${(opensAbove ? above : below) - 12}px`)
      popup.style.top = opensAbove ? 'auto' : `${rect.bottom + 4}px`
      popup.style.bottom = opensAbove ? `${window.innerHeight - rect.top + 4}px` : 'auto'
      queueMicrotask(() => {
        if (popup.matches(':popover-open')) items[0].focus()
      })
    })
    trigger.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown') return
      event.preventDefault()
      popup.showPopover()
    })
    popup.addEventListener('keydown', event => {
      event.stopPropagation()
      const index = items.findIndex(item => item === document.activeElement)
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step = event.key === 'ArrowDown' ? 1 : -1
        items[(index + step + items.length) % items.length].focus()
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        popup.hidePopover()
        trigger.focus()
      }
    })
    popup.addEventListener('focusout', event => {
      if (event.relatedTarget && !popup.contains(event.relatedTarget as Node) && popup.matches(':popover-open')) {
        popup.hidePopover()
      }
    })
    return {
      trigger,
      popup,
      showState(ids: readonly TableCommandId[]) {
        const selected = choices.filter(([id]) => ids.includes(id)).map(([, text]) => text)
        trigger.textContent = selected.length ? `${label}: ${selected.join(', ')}` : label
        choices.forEach(([id], index) => items[index].setAttribute('aria-checked', String(ids.includes(id))))
      },
    }
  }

  const table = line('This table')
  const headerId: TableCommandId = `table-headers-${mode}`
  const row = menu('Row', rowActions)
  const column = menu('Column', columnActions)
  table.append(group('Headers', headers, true), row.trigger, row.popup, column.trigger, column.popup)

  const cell = line('This cell')
  const align = menu('Align', alignment, 'radio')
  const shade = menu('Shade', shading, 'checkbox')
  cell.append(
    group('Text style', [['table-cell-bold', 'Bold'], ['table-cell-italic', 'Italic'], ['table-cell-highlight', 'Highlight']]),
    align.trigger, align.popup,
    group('Symbols', [['table-cell-icon', 'Icon'], ['table-cell-tick', 'Tick'], ['table-cell-cross', 'Cross']]),
    shade.trigger, shade.popup
  )
  for (const [id] of headers) buttons.get(id)?.setAttribute('aria-pressed', String(id === headerId))
  return {
    element,
    setPressed(id: TableCommandId, pressed: boolean) {
      buttons.get(id)?.setAttribute('aria-pressed', String(pressed))
    },
    showCellState(alignValue: TableAlignment, shades: TableShade[]) {
      align.showState([`table-align-${alignValue === 'center' ? 'centre' : alignValue}`])
      shade.showState(shades.map<TableCommandId>(scope => `table-shade-${scope}`))
    },
    focusLast: () => shade.trigger.focus(),
  }
}
