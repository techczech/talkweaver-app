import { renderTableBlock, tableFromColumns, type TableBlock } from '../../../../compiler/scripts/lib/06-table-renderer.mjs'
import { tableCellParts, type ResolveLegacyTableIcon } from '../../../../compiler/scripts/lib/table-markup.mjs'
import type { SlideObjectPaint } from '../../../../compiler/scripts/lib/slide-paint.mjs'
import { parseTable } from '../../../shared/objects/object-markup.ts'
import { sanitiseRenderedSvg } from '../../../shared/objects/sanitise-svg.ts'
import type { ObjectBlock } from '../extensions/objectBlocks/detect.ts'

type Node = { text: string; children: Node[] }

/** Follow the lexer's indentation ladder, including legacy tables the editable grid refuses. */
export function triggerTable(source: string): TableBlock {
  const roots: Node[] = []
  const stack: Array<{ indent: number; node: Node }> = []
  for (const line of source.split('\n')) {
    const match = /^(\s*)(?:[-*]\s+|\d+[.)]\s+)(.+)$/.exec(line)
    if (!match) continue
    const indent = match[1].replace(/\t/g, '  ').length
    const node = { text: match[2].trim().replace(/<br\s*\/?>/gi, '\n'), children: [] }
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop()
    if (stack.length) stack[stack.length - 1].node.children.push(node)
    else roots.push(node)
    stack.push({ indent, node })
  }
  return tableFromColumns(roots.map(node => node.text), roots.map(node => node.children.map(child => child.text)))
}

type TableIcon = { svg: string; legacyKey: string | null }
const missingIcon: TableIcon = { svg: '', legacyKey: null }
const iconPictures = new Map<string, Promise<TableIcon>>()

function tableIcon(key: string): Promise<TableIcon> {
  const cached = iconPictures.get(key)
  if (cached) return cached
  const pending = (window.tw?.icons?.svg(key) ?? Promise.resolve(null)).then(svg => {
    if (!svg) return missingIcon
    const clean = sanitiseRenderedSvg(svg)
    // The list lexer accepts a prefixed fallback in braces, but requires a
    // real glyph for :shortcodes: and bare svgl: brands.
    const legacyKey = /^(?:lucide|svgl|tabler):/.test(key) || !key.includes(':')
      ? (svg.includes('data-icon-fallback=') ? 'fallback:' : '') + key : null
    return { svg: 'svg' in clean ? clean.svg : '', legacyKey }
  }).catch(() => missingIcon)
  if (iconPictures.size >= 128) {
    const oldest = iconPictures.keys().next().value
    if (oldest !== undefined) iconPictures.delete(oldest)
  }
  iconPictures.set(key, pending)
  return pending
}

export function loadTableLegacyIcons(cells: string[]): Promise<ResolveLegacyTableIcon> | null {
  const requested = new Set<string>()
  for (const cell of cells) tableCellParts(cell, key => { requested.add(key); return null })
  if (!requested.size) return null
  return Promise.all([...requested].map(async key => [key, (await tableIcon(key)).legacyKey] as const))
    .then(entries => {
      const keys = new Map(entries)
      return key => keys.get(key) ?? null
    })
}

export function tablePreview(block: ObjectBlock, paint?: SlideObjectPaint): HTMLElement | null {
  const pipe = block.kind === 'gfm-table' ? parseTable(block.source) : null
  const model = block.kind === 'trigger-table' ? triggerTable(block.source)
    : pipe ? { type: 'table' as const, header: pipe.cells[0], rows: pipe.cells.slice(1), alignments: pipe.alignments } : null
  if (!model || model.header.length === 0) return null
  const host = document.createElement('div')
  host.className = 'tw-obj-body tw-table-preview'
  if (paint?.style) host.setAttribute('style', paint.style)
  paintEditableTable({ ...model, style: block.tableStyle }, table => {
    table.classList.add('tw-obj-table')
    host.replaceChildren(table)
  })
  return host
}

/** Use the slide's cell rendering for both authoring surfaces. */
export function paintEditableTable(model: TableBlock, update: (table: HTMLTableElement) => void): void {
  const paint = (draw: (key: string) => string, resolveLegacyIcon?: ResolveLegacyTableIcon) => {
    const container = document.createElement('div')
    container.innerHTML = renderTableBlock(model, draw, resolveLegacyIcon)
    const table = container.querySelector('table')
    if (!table) return
    // In the editor, clicking starts an edit. Links become actionable on the slide.
    for (const link of table.querySelectorAll('a')) link.removeAttribute('href')
    update(table)
  }
  const requested = new Set<string>()
  paint(key => { requested.add(key); return '' }, key => { requested.add(key); return null })
  if (requested.size) void Promise.all([...requested].map(async key => [key, await tableIcon(key)] as const))
    .then(entries => {
      const pictures = new Map(entries)
      paint(key => pictures.get(key)?.svg ?? '', key => pictures.get(key)?.legacyKey ?? null)
    })
}
