import type { ProjectionRow } from '../../../preload'
import { LAYOUTS } from '../../../shared/layout-registry/entries'
import {
  canTakeAllLayouts, clearPointRow, previewLayout, readSlideShape, reconcileSlideDesign, resetLayoutOptions, setLayout, setListLayout, setLayoutOptions, setQuoteForm, suggestLayouts,
  type LayoutOptionChoice, type QuoteFormChoice, type SlideRef
} from '../../../shared/layout-verbs'
import { listLayoutCandidates, type LayoutPreviewCheck } from '../../../shared/list-layout-suggestions'
import type { ListLayoutStructure } from '../../../shared/list-layout-structure'
import type { InspectorBindingModel, InspectorModel } from './inspectorModel'
import { clearLineIcon, lineIconState } from '../../../shared/icon-verbs'
import { readOutlineSlides, type OutlineSlides } from '../../../shared/feedback-accept'
import { reportTriggerMergeWarnings } from '../../../shared/trigger-line'
import { defaultTitlePlacementForLayout } from '../../../shared/deck-frame'
import { parseHeadingAttrs } from '../../../../compiler/scripts/lib/02-triggers-layout.mjs'
import { tableStyle } from '../../../../compiler/scripts/lib/table-markup.mjs'

export type PanelEdit = { layout?: string; options?: readonly LayoutOptionChoice[]; reset?: readonly string[]; clearRow?: boolean; structure?: ListLayoutStructure }
export type Design = PanelEdit & { label: string; why?: string; unavailable?: string; ariaDisabled?: boolean; current?: boolean; reapply?: boolean; check?: LayoutPreviewCheck; preferredQuote?: boolean; titlePlacement?: boolean }

const LIST_VARIANTS = new Set(['Title and points', 'Numbered', 'Numbers in boxes', 'Name beside points'])
const ICON_VARIANTS = new Set(['Icon list', 'Icon boxes', 'Logo list', 'Logo boxes', 'Row of icons', 'Icon bands + picture'])
const MAIN_POINT_DESIGNS = new Set(['Title and points', 'Numbered', 'Icon list', 'Icon boxes', 'Logo boxes', 'Row of icons'])
const CARD_TYPES = new Set(['cards', 'grid', '2col', '3col', 'columns', 'smartart', 'contrast', 'compare'])
const GRAPHIC_TYPES = new Set(['chart', 'barchart', 'piechart', 'linechart', 'equation', 'stats', 'sigmoid',
  'flow', 'process', 'steps', 'pyramid', 'cycle', 'orgchart', 'conceptmap', 'system-map', 'mindmap', 'timeline', 'timetable'])

function designFamily(design: Design): string {
  const layout = design.layout
  if (design.titlePlacement) return 'Title placement'
  if (design.label === 'Quote' || layout === 'quote' || layout === 'image-quote') return 'Quote'
  if (ICON_VARIANTS.has(design.label) || layout === 'iconrow') return 'Icons and logos'
  if (LIST_VARIANTS.has(design.label) || layout === 'list' || layout === 'stmt-list') return 'Lists'
  if (layout && CARD_TYPES.has(layout)) return 'Cards and boxes'
  if ((layout && GRAPHIC_TYPES.has(layout)) || ['Stats', 'Timeline', 'Chart'].includes(design.label)) return 'Charts and graphics'
  if (layout === 'table' || layout === 'table-outline' || design.label === 'Table') return 'Tables'
  return 'Other designs'
}

export function groupDesigns(designs: readonly Design[]): Array<{ label: string; items: Design[] }> {
  const byFamily = new Map<string, Design[]>()
  for (const design of designs) {
    const family = designFamily(design)
    const group = byFamily.get(family)
    if (group) group.push(design)
    else byFamily.set(family, [design])
  }
  const rank = (label: string, items: Design[]): number => label === 'Quote' && items.some(item => item.preferredQuote) ? 0
    : items.some(item => item.current) ? 1 : label === 'Lists' ? 2 : label === 'Icons and logos' ? 3 : 4
  return [...byFamily].map(([label, items]) => ({ label, items }))
    .sort((a, b) => rank(a.label, a.items) - rank(b.label, b.items))
}

/** Start with a card from each fitting family, then fill with its main variants. */
export function designPictureOrder(designs: readonly Design[]): Design[] {
  const groups = groupDesigns(designs)
  const first = groups.map(group => group.items.find(design => design.current) ?? group.items[0])
  const remaining = designs.filter(design => !first.includes(design))
  const primary = (design: Design): number => MAIN_POINT_DESIGNS.has(design.label) ? 0
    : LIST_VARIANTS.has(design.label) || ICON_VARIANTS.has(design.label) ? 1 : 2
  return [...first, ...remaining.sort((a, b) => primary(a) - primary(b))]
}

export const option = (group: string, token: string): LayoutOptionChoice => ({ group, token })
export type PictureSide = 'left' | 'right' | 'above'
export const isPointListLayout = (layout: string): boolean => ['list', 'list-visual', 'copy-visual'].includes(layout)
export const TITLE_PLACEMENT_GROUPS = ['title-placement', 'title-display']
export const TITLE_GROUPS = [...TITLE_PLACEMENT_GROUPS, 'title-look', 'title-look-tone', 'font-title', 'title-icon']
export const TITLE_STYLES = [
  ['Plain', '', ''], ['Tab', 'titlelook=tab', ''], ['Soft tab', 'titlelook=tab', 'titlelook-tone=soft'],
  ['Kicker', 'titlelook=kicker', ''], ['Label', 'titlelook=label', ''],
  ['Section strip', 'titlelook=tab-strip', ''], ['Intro only', 'titlelook=intro-then-none', '']
] as const

export function panelEdit(text: string, slide: SlideRef, edit: PanelEdit, layout: string, preview = false): string {
  const entry = edit.layout && LAYOUTS.find(candidate => candidate.name === edit.layout)
  if (entry && entry.resolvesTo?.key === 'liststyle') {
    edit = { ...edit, layout: 'list', options: [option('list-style', entry.name), ...(edit.options ?? [])] }
  }
  if (edit.clearRow) {
    text = clearPointRow(text, slide)
    layout = 'list'
    if (!edit.reset) edit = { ...edit, layout }
  }
  text = reconcileSlideDesign(text, slide, layout, edit.layout, edit.options)
  if (edit.layout && (edit.structure || ['2col', '3col', 'annotated'].includes(edit.layout))) {
    const written = setListLayout(text, slide, { layout: edit.layout, structure: edit.structure, options: edit.options })
    if (!preview) reportTriggerMergeWarnings(written.warnings)
    return written.outline
  }
  if (edit.reset) {
    const result = resetLayoutOptions(text, slide, edit.reset).outline
    if (!edit.reset.includes('title-icon')) return result
    const at = readOutlineSlides(result).slides.find(candidate => typeof slide === 'string' ? candidate.id === slide : candidate.line === slide.headingLine)
    if (!at) return result
    const state = lineIconState(result, at.start)
    if (!state.ok || !state.key) return result
    const cleared = clearLineIcon(result, at.start)
    return cleared.ok ? cleared.text : result
  }
  const changesPlacement = edit.options?.some(choice => choice.group === 'title-display')
  const before = changesPlacement ? resetLayoutOptions(text, slide, ['title-placement', 'title-display']).outline : text
  if (edit.layout === 'list' && edit.options?.some(choice => choice.group === 'list-style' && choice.token)) {
    const edited = setLayoutOptions(before, slide, edit.options, 'list')
    if (!preview) reportTriggerMergeWarnings(edited.warnings)
    return edited.outline
  }
  if (edit.layout && preview) return previewLayout(before, slide, edit.layout, edit.options)
  const form = edit.options?.length === 1 && edit.options[0].group === 'quote-form' ? edit.options[0] : null
  if (form) return setQuoteForm(text, slide, (form.token.replace(/^form=/, '') || 'auto') as QuoteFormChoice, layout).outline
  const edited = edit.layout ? setLayout(before, slide, edit.layout, edit.options)
    : edit.options?.length ? setLayoutOptions(before, slide, edit.options, layout) : null
  if (edited && !preview) reportTriggerMergeWarnings(edited.warnings)
  return edited?.outline ?? text
}

export function titlePlace(where: 'top' | 'side' | 'hidden'): LayoutOptionChoice[] {
  return [
    option('title-display', where === 'hidden' ? '' : 'title=show'),
    option('title-placement', where === 'top' ? 'titletop' : where === 'side' ? 'sidebar' : 'notitle')
  ]
}

export const TABLE_STYLES = [
  ['Header row', 'Column names stand out', 'row', true],
  ['Rows only', 'Lighter, for reading across', 'none', false],
  ['First column leads', 'When each row is a thing', 'column', true],
  ['Row bands', 'One band per row', 'row', false],
  ['Plain grid', 'As pasted', 'none', true]
] as const

function tableDesigns(trigger: string): Design[] {
  const { attrs } = parseHeadingAttrs(trigger)
  const style = tableStyle(attrs)
  const authoredHeaders = ['headers', 'table-header', 'table-first-column'].some(key => Object.hasOwn(attrs, key))
  return TABLE_STYLES.map(([label, why, headers, columns]) => {
    const bands = label === 'Row bands'
    const options = [option('table-columns', columns ? '' : 'table-columns=off'),
      option('table-bands', bands ? 'table-bands=on' : '')]
    // Presets may supply a default for an unconfigured table. The Headers
    // controls own any explicit preference, including the older spellings.
    if (!authoredHeaders && headers !== 'row') {
      options.push(option('table-header', 'table-header=off'))
      if (headers === 'none') options.push(option('table-first-column', 'table-first-column=off'))
    }
    return { label, why, options, current: headers === style.headers && columns === style.columnRules && bands === style.rowBands }
  })
}

export const DESIGN_PAGES: Readonly<Record<string, string>> = {
  quote: 'Quote', contrast: 'Contrast', cards: 'Cards', timeline: 'Timeline', flow: 'Flow',
  chart: 'Chart', barchart: 'Chart', piechart: 'Chart', linechart: 'Chart', equation: 'Equation',
  'system-map': 'System map', chat: 'Chat simulation', 'chat-lanes': 'Chat simulation',
  terminal: 'Terminal simulation', 'terminal-agent': 'Terminal simulation', carousel: 'Subslides'
}

const POINT_DESIGN_NAMES: Readonly<Record<string, string>> = {
  list: 'Title and points', iconlist: 'Icon list', numbered: 'Numbered'
}

export function designName(layout: string, registryLabel: string): string {
  return POINT_DESIGN_NAMES[layout] ?? DESIGN_PAGES[layout] ?? registryLabel
}

export const OWN_LABELS: Readonly<Record<string, string>> = {
  'quote-form': 'Quote form', variant: 'Variant', form: 'Form', 'cards-icons': 'Icons on the cards',
  'timeline-mode': 'Shape', direction: 'Direction', 'chart-shape': 'Chart shape',
  'chart-values': 'Values', shape: 'Shape', palette: 'Colours',
  'sim-open': 'The assistant’s working', 'sim-reveal': 'Messages appear', 'sim-size': 'Text size',
  'poll-type': 'Type', 'poll-results': 'Results', 'poll-skip': 'People who skip a row'
}

export function designsFor(text: string, slide: SlideRef, row: ProjectionRow, model: InspectorModel,
  hasLogos: boolean, pictureSide: PictureSide | null, trigger: string, read: OutlineSlides): Design[] {
  const layout = row.has_table && !model.layoutName ? 'table' : model.layoutName ?? 'list'
  const tokens = model.selectedTokens
  const targetTitles = new Map<string, string>()
  const inheritedTitle = (target: string): string => {
    const title = targetTitles.get(target) ?? defaultTitlePlacementForLayout(text, row.source_line ?? null, target)
    targetTitles.set(target, title)
    return title
  }
  const placement = (where: 'top' | 'side', target: string): LayoutOptionChoice[] => {
    const requested = where === 'side' ? 'left' : 'top'
    if (inheritedTitle(target) === requested) return [option('title-display', ''), option('title-placement', '')]
    return target === layout && row.title_layout === requested ? [] : titlePlace(where)
  }
  if (layout === 'table' || layout === 'table-outline') {
    const tables = tableDesigns(trigger)
    return [...tables.map(design => ({ ...design, options: [...design.options!, ...placement('top', layout)],
      current: design.current && row.title_layout === 'top' })), {
      label: 'Title at the side', why: 'More room for rows',
      current: row.title_layout === 'left',
      options: [...tables[1].options!, ...(inheritedTitle(layout) === 'left'
        ? placement('side', layout)
        : [...titlePlace('side'), option('title-placement', 'split=30')])]
    }]
  }
  const own = model.board ? 'Board' : tokens['poll-type']?.startsWith('poll=') ? 'Poll' : DESIGN_PAGES[layout]
  const shape = layout === 'quote' ? undefined : readSlideShape(text, slide, read)
  const quote: Design[] = shape?.quotes
    ? [{ label: 'Quote', layout: 'quote', why: 'This slide contains a quotation', preferredQuote: shape.fullQuotation }] : []
  const candidates = !model.board && !tokens['poll-type'] && layout !== 'carousel'
    ? listLayoutCandidates(text, slide, hasLogos, read) : null
  if (own && !candidates && layout !== 'carousel') return [
    { label: own, why: 'What this slide is now', current: true },
    ...quote,
    { label: 'Title and points', unavailable: 'Needs a list of points' }
  ]
  if (layout === 'carousel') return [
    { label: 'Carousel', why: 'One subslide at a time', current: row.title_layout !== 'left' },
    { label: 'Title at the side', why: 'A coloured panel for the title', options: titlePlace('side'), current: row.title_layout === 'left' }
  ]
  if (!(row.has_design_content ?? (row.bullet_count || row.image_count || row.has_table))) return []

  const hasPicture = row.image_count > 0
  const keepPlacement = (target: string): LayoutOptionChoice[] => {
    const where = row.title_layout
    if (target === layout || tokens['title-placement'] || inheritedTitle(target) === where) return []
    if (where === 'left') return titlePlace('side')
    return where === 'top' || where === 'hidden' ? titlePlace(where) : []
  }
  const titleDesigns: Design[] = (candidates || (isPointListLayout(layout) && row.bullet_count > 0))
    ? (['top', 'side'] as const).map(where => {
      const requested = where === 'side' ? 'left' : 'top'
      const inherits = inheritedTitle(layout) === requested
      const unavailable = where === 'side' && layout === 'iconrow' && row.title_layout !== 'left'
        ? 'The points need the full width to keep their arrangement' : undefined
      return {
        label: where === 'top' ? 'Title on top' : 'Title at the side',
        titlePlacement: true,
        current: row.title_layout === requested,
        unavailable,
        reapply: inherits && TITLE_PLACEMENT_GROUPS.some(group => tokens[group]),
        ...(inherits ? { reset: TITLE_PLACEMENT_GROUPS } : { options: titlePlace(where) })
      }
    }) : []
  const pictureAbove: Design = {
    label: 'Picture above', why: 'A wide picture, points in a row',
    ...(layout === 'iconrow' ? {} : { layout: 'iconrow' }),
    options: [...placement('top', 'iconrow'), option('media-placement', 'image=above')],
    current: layout === 'iconrow' && pictureSide === 'above' && row.title_layout === 'top'
  }
  const listStyle = tokens['list-style'] ?? ''
  const form = tokens['iconlist-variant'] || (row.bullet_count > 3 ? 'iconlist=list' : 'iconlist=boxes')
  const unpinnedListStyle = (style: string): string => style === 'plainlist' && row.has_pinned_point_icons ? style
    : (style === 'plainlist' ? '' : style) === model.deckListStyle ? '' : style
  const points = (style: string, variant = '', side = 'image=right'): PanelEdit => ({
    ...(layout !== 'list' ? { layout: 'list' } : {}),
    options: [...keepPlacement('list'), option('list-style', unpinnedListStyle(style)), option('iconlist-variant', variant),
      ...(hasPicture ? [option('media-placement', side)] : [])]
  })
  const list = (label: string, why: string, style: string, variant = '', side = 'image=right'): Design => ({
    label, why, ...points(style, variant, side),
    current: isPointListLayout(layout) &&
      (listStyle === style || (style === 'plainlist' && !listStyle)) && (!variant || form === variant) &&
      (!hasPicture || (pictureSide !== null && `image=${pictureSide}` === side))
  })
  const iconBoxes = list(hasPicture ? 'Icon bands + picture' : 'Icon boxes', 'One box per point', 'iconlist', 'iconlist=boxes')
  const designs: Design[] = [
    ...quote,
    list(POINT_DESIGN_NAMES.list, 'The plain start', 'plainlist'),
    ...(hasLogos ? [
      list('Logo list', 'These names have logos', 'logolist', 'iconlist=list'),
      list('Logo boxes', 'One box per name', 'logolist', 'iconlist=boxes')
    ] : []),
    ...(row.bullet_count > 1 || iconBoxes.current ? [iconBoxes] : []),
    list(POINT_DESIGN_NAMES.iconlist, 'An icon beside each point', 'iconlist', 'iconlist=list'),
    ...(hasPicture ? [
      list('Picture on the left', 'Picture first, then points', 'iconlist', 'iconlist=list', 'image=left'),
      ...(row.bullet_count > 0 || layout === 'iconrow' ? [pictureAbove] : [])
    ] : []),
    list(POINT_DESIGN_NAMES.numbered, 'When the order matters', 'numbered', 'iconlist=list'),
    list('Numbers in boxes', 'One numbered box per point', 'numbered', 'iconlist=boxes'),
    ...(!hasPicture ? [{ label: 'Row of icons', why: 'Light, no boxes', layout: 'iconrow', options: placement('top', 'iconrow'), current: layout === 'iconrow' }] : [])
  ]
  if (candidates) {
    const byName = new Map(designs.map(design => [design.label, design]))
    const pointChecks: Record<string, { layout: string; selector?: string }> = {
      'Title and points': { layout: 'list', selector: '.fl-plain' },
      'Icon boxes': { layout: 'list', selector: '.fl-cards:not(.fl-numbered)' },
      'Icon list': { layout: 'list', selector: '.fl-iconlist-list' },
      'Icon bands + picture': { layout: 'list', selector: '.fl-cards:not(.fl-numbered)' },
      'Picture on the left': { layout: 'list', selector: '.fl-iconlist-list' },
      'Picture above': { layout: 'iconrow' },
      'Logo list': { layout: 'list', selector: '.fl-iconlist-list:not(.fl-numbered)' },
      'Logo boxes': { layout: 'list', selector: '.fl-cards:not(.fl-numbered)' },
      Numbered: { layout: 'list', selector: '.fl-numbered' },
      'Numbers in boxes': { layout: 'list', selector: '.fl-numbered.fl-cards' }
    }
    const words = candidates[0].check.words
    const refusals = new Map(candidates.filter(candidate => candidate.reason).map(candidate => [candidate.label, candidate.reason]))
    const inherited = designs.filter(design => pointChecks[design.label] || design.layout === 'iconrow').map(design => ({
      ...design, unavailable: design.current ? undefined : refusals.get(design.label),
      check: design.current || refusals.has(design.label) ? undefined : { ...(pointChecks[design.label] ?? { layout: 'iconrow', selector: '.icon-row,.iconrow' }), words }
    }))
    const other = candidates.flatMap((candidate): Design[] => {
      if (byName.has(candidate.label) || candidate.layout === 'plainlist') return []
      const current = candidate.layout === layout && !candidate.structure && !candidate.reason
        && (candidate.options ?? []).every(choice => choice.token === (tokens[choice.group] ?? ''))
        && (candidate.layout !== 'annotated' || listStyle === 'annotated')
      const target = candidate.check.layout ?? candidate.layout
      const options = candidate.check.title ? candidate.options : [
        ...(candidate.options ?? []), ...(target === 'iconrow' ? placement('top', target) : keepPlacement(target))
      ]
      return [{ label: candidate.label, layout: candidate.layout, options,
        structure: candidate.structure, why: candidate.whatChanges, current, unavailable: candidate.reason,
        check: current || candidate.reason ? undefined : candidate.check }]
    })
    const all = [...quote, ...inherited, ...other]
    if (!all.some(design => design.current)) {
      const entry = LAYOUTS.find(item => item.name === layout)
      const label = own ?? entry?.label ?? 'Current design'
      const existing = all.find(design => design.label === label)
      if (existing) all.splice(all.indexOf(existing), 1)
      all.unshift({ label, why: 'What this slide is now', current: true })
    }
    return [...all, ...titleDesigns]
  }

  const fits = canTakeAllLayouts(text, slide, read)
  const suggested = suggestLayouts(text, slide, read)
  const represented = new Set(['list', 'numbered', 'iconlist', 'iconrow', 'logolist', ...(quote.length ? ['quote'] : [])])
  for (const candidate of suggested) {
    if (represented.has(candidate.layout)) continue
    const entry = LAYOUTS.find(item => item.name === candidate.layout)
    if (entry) designs.push({ label: designName(entry.name, entry.label), why: candidate.why, layout: entry.name })
  }
  if (!designs.some(design => design.current)) {
    const entry = LAYOUTS.find(item => item.name === layout)
    if (entry) designs.unshift({ label: designName(entry.name, entry.label), why: 'What this slide is now', current: true })
  }
  for (const [name, label, reason] of [['timeline', 'Timeline', 'Needs dates in the points'], ['table', 'Table', 'Needs rows and columns']]) {
    if (!designs.some(design => design.label === label)) {
      const fit = fits.get(name)
      designs.push({ label, unavailable: fit?.ok === false ? fit.reason : reason })
    }
  }
  if (!hasLogos) designs.push({ label: 'Logo list', unavailable: 'No names with a known logo' })
  return [...designs, ...titleDesigns]
}

export function pageForBinding(binding: InspectorBindingModel, own: string | undefined, table: boolean): string {
  const key = binding.group.key
  if (TITLE_GROUPS.includes(key)) return 'title'
  if (key === 'section-colour') return 'colour'
  if (key === 'media-placement' || key === 'media-title') return 'picture'
  if (key === 'font-body') return table ? 'table' : 'points'
  if (key.startsWith('table-')) return 'table'
  if (['list-style', 'number-style', 'iconlist-variant'].includes(key)) return 'points'
  if (key === 'icon-level') return 'icons'
  if (own && (binding.source === 'entry' || key === 'poll-type' || key.startsWith('poll-') || key.startsWith('board-'))) return 'own'
  return 'more'
}
