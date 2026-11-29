// Single layout registry for every authoring surface and compiler trigger.
//
// PARITY TARGETS:
// - compiler/scripts/triggers.mjs is the live compiler resolver for bare-word triggers.
// - docs/layout-sampler-outline.md must mention every registry entry name.
// - scripts/test-layout-registry-parity.mjs enforces both directions.
//
// ADR-0006 keeps layout knowledge here: pickers and autocomplete consume this registry instead of
// maintaining private vocabularies. Entries are never deleted just because rendering is uncertain;
// use status: "unverified" until coverage catches up.

export type LayoutCategory = 'everyday' | 'structural' | 'specialised' | 'diagrams' | 'modes'
/** ADR-0032 §4: the picker's groups, derived from the category (structural -> Structure). */
export type LayoutPurpose = 'Everyday' | 'Structure' | 'Diagrams' | 'Modes' | 'Specialised'
export type LayoutKind = 'layout' | 'component' | 'modifier' | 'container'
/**
 * ADR-0023 §2 (A3): where a slide's title goes when the author set no override.
 * Declared once per layout here; the compiler reads it from the generated trigger dictionary
 * (TITLE_REGIME_BY_LAYOUT) and never keeps a second list.
 *   sidebar  tint rail on the left, title vertically centred, content column centred (text layouts)
 *   top      title at the top with the hairline rule, content band centred below (full-band structures)
 *   hidden   title not painted; the navigation h1 stays as sr-only (quote, compare, image-quote)
 *   own      structural slides that compose their whole stage (title, section, subsection, closing)
 */
export type TitleRegime = 'sidebar' | 'top' | 'hidden' | 'own'
export type LayoutStatus = 'stable' | 'unverified' | 'experimental'
// GFM-table detection remains hardcoded in detect.ts; registry derivation belongs with C-D.
export type ObjectStorage = 'trigger-list' | 'fence'
export type ObjectEditor = 'grid' | 'outline' | 'source'

export interface OptionValue {
  token: string
  label: string
  description?: string
  /** Colour options render a dot in this hex beside the label (ADR-0005 palette names). */
  swatch?: string
  /**
   * T32 (Decision 1A): further authored tokens this ONE button also means. The button still
   * writes its canonical `token`; the extras only make the row READ them (selectionForGroup
   * lights this button for them, and a rival commit sweeps them with the rest of the group).
   * The case that needs it: Plain accepts the authored `{plainlist}` override, so a list that
   * explicitly opts out of a deck-wide icons default still lights Plain.
   */
  altTokens?: string[]
  /**
   * ADR-0028 §10: when THIS value is relevant, read exactly as a group's `appliesTo` (every
   * declared facet must hold; a fact the caller does not know never excludes). Centred statements
   * declare `titlePainted: false`: the Inspector offers them only on a statement without a title.
   */
  appliesTo?: OptionApplicability
}

/**
 * ADR-0020 §5 — WHEN an option group is relevant, declared as data.
 *
 * Before this declaration existed, `groupApplies` hard-coded two rules by group name (the poll
 * limits by poll type; Container mode on `##`/parents) and nothing else, so every other global
 * group rendered on every slide — Media placement on a chart, Claim style on a table, Title
 * placement on a section divider. The registry now carries the rule and `options.ts` is a pure
 * interpreter: no surface decides relevance for itself.
 *
 * READING THE SHAPE
 * - Every declared facet must hold (AND). An undeclared facet constrains nothing.
 * - A fact the calling context does not know NEVER excludes a group. An unresolved layout has no
 *   name, kind or regime, so a plain `###` slide keeps the universal groups; `requiresTokens` is
 *   likewise skipped when the caller passes no `selectedTokens` (that two-stage filter is what the
 *   Inspector has always done: `optionGroupsForSlide` offers the candidates, then re-filters them
 *   once the authored trigger line is parsed).
 * - `layouts` is the positive membership test, `excludeLayouts` the negative one. Which direction
 *   a group uses is a judgement about its default for a layout nobody has considered yet: Claim
 *   style names the prose layouts it belongs to (a new layout does not silently gain a type
 *   treatment), Media placement names the bodies that can never hold a media slot (a new layout
 *   inherits the compiler's "any layout with an authored {image=left|right}" arm).
 * - `anyOf` is a disjunction of whole clauses, for the one rule that is genuinely an OR: Container
 *   mode belongs on a `##` section OR on any heading that has child slides.
 */
export interface OptionApplicability {
  /** The resolved entry's kind must be one of these. */
  kinds?: readonly LayoutKind[]
  /** The resolved layout must be one of these names (its registry name, not a compiled alias). */
  layouts?: readonly string[]
  /** The resolved layout must NOT be one of these names. */
  excludeLayouts?: readonly string[]
  /** The resolved layout's ADR-0023 §2 title regime must be one of these. */
  titleRegimes?: readonly TitleRegime[]
  /** The slide's authored heading level must be one of these. */
  headingLevels?: readonly number[]
  /** The slide must have child slides beneath it. */
  requiresChildren?: boolean
  /**
   * Whether the compiled slide paints its title (true: a rail or top title; false: no title is
   * painted, as on a heading-only statement). Judged only when the caller knows it.
   */
  titlePainted?: boolean
  /**
   * Whether the slide has a LEFT title panel (`data-title-layout="left"`: a painted title or the
   * empty statement sidebar). A top title or a hidden one is panel-free. Judged only when known.
   */
  titlePanel?: boolean
  /**
   * Another group's selection must already be one of the listed tokens — checked only when the
   * caller supplies `selectedTokens`, so a candidate listing never loses the group.
   */
  requiresTokens?: Readonly<Record<string, readonly string[]>>
  /** At least one of these clauses must hold, in addition to the facets declared beside it. */
  anyOf?: readonly OptionApplicability[]
  /**
   * ADR-0032 amendment point 5 (ticket 08): the slide must be a step of the talk's pre-work
   * section, of one of these kinds (compiler/scripts/lib/prework.mjs). The exception to the rule
   * above: a caller that did not read the section is not offered the group.
   */
  preworkKinds?: readonly PreworkStepKind[]
  /**
   * 0.38 ticket 13: the slide must carry an embedded page ([Embed:] / [Simulation:]) AND body
   * text. Like `preworkKinds`, a caller that did not read the slide is not offered the group.
   */
  embedBesideText?: boolean
}

/** The kinds of a pre-work step (compiler/scripts/lib/prework.mjs PREWORK_KINDS). */
export type PreworkStepKind = 'slide' | 'check' | 'question' | 'task'

export interface OptionGroup {
  key: string
  label: string
  values: OptionValue[]
  preview?: 'thumbs' | 'segmented'
  /** Positive integer input, sharing the canonical trigger-line commit path. */
  numberKey?: string
  /**
   * Ticket 04: the slide's reactions ({reactions=…}, ADR-0027 amendment §6). A list-valued open key:
   * the group's control is Standard · Choose · Custom · Off, and any `reactions=` token that
   * compiler/scripts/lib/reaction-sets.mjs reads is this group's value, on the same commit path.
   */
  reactionsKey?: 'reactions'
  allowUnlimited?: boolean
  /** Accepted value-form triggers that intentionally do not create duplicate UI choices. */
  dictionaryTokens?: string[]
  /**
   * Where a newly written token of this group goes on the Trigger line: straight after the last
   * token whose key is one of these (ADR-0032: a board's settings follow `{poll=board}`, before the
   * id). Undeclared, or no such token on the line: after the layout token, else at the end.
   */
  anchorKeys?: readonly string[]
  /**
   * ADR-0020 §5. Required on every GLOBAL_OPTION_GROUPS entry (scripts/test-option-applicability
   * enforces it). A group declared inside a layout's own `options` needs none: it applies to that
   * layout by construction.
   */
  appliesTo?: OptionApplicability
  /**
   * T32 (Decision 2A): the Inspector section a GLOBAL group renders in. Undeclared means Slide, the
   * catch-all. Entry-owned groups, and global groups a modifier entry adopts (iconlist-variant),
   * always render in the slide's own layout section, so they need no field. A group that only
   * applies because of another group's value nests under that group — in that group's section —
   * whatever it declares here (`sectionedOptionGroups`, options.ts, derives it from `appliesTo`).
   */
  section?: GlobalOptionSection
  /**
   * T32 (Decision 2A, as drawn): the shorter label the group carries INSIDE an Inspector section,
   * whose heading already names the context ("Placement" under Title). Every other surface — the
   * ⌘L picker, the inline palette, the control's accessible name — keeps `label`.
   */
  sectionLabel?: string
}

/** The Inspector sections a global group can declare (T32, Decision 2A). */
export type GlobalOptionSection = 'title' | 'slide' | 'steps' | 'poll' | 'audience' | 'prework'
/** Every Inspector section, in its fixed order: the slide's own layout first. */
export type InspectorSectionId = 'layout' | GlobalOptionSection

export interface ObjectDeclaration {
  storage: ObjectStorage
  /** Older written forms that remain readable but are never manufactured by insert doors. */
  compatStorage?: ObjectStorage[]
  widget: string
  editor: ObjectEditor
  emptySkeleton: () => string
}

export interface LayoutDef {
  name: string
  label: string
  trigger: string
  aliases: string[]
  triggerWords: string[]
  kind: LayoutKind
  /**
   * ADR-0023 §2: the layout's title regime. Required on every `kind: 'layout'` entry; also
   * declared on the component/container entries that become a compiled layout slug of their own
   * ({code}, {carousel}). Author overrides in the title-placement / title-display option groups
   * beat it; nothing else does.
   */
  titleRegime?: TitleRegime
  status: LayoutStatus
  sample: string
  /** Markdown body structure shown by Explain, beside the canonical sample. */
  authoring?: string
  description: string
  category: LayoutCategory
  /** ADR-0032 §4: the picker group this entry is browsed under. */
  purpose: LayoutPurpose
  /** ADR-0032 §5: one plain-words line on when the layout suits the content. Required when picker-eligible. */
  whenItFits?: string
  /** ADR-0032 §4: false keeps the entry out of the picker (component-kind entries; board-only `names`). */
  pickerEligible?: false
  cssModule?: string
  sectionOnly?: true
  resolvesTo?: { key: string; value: string | boolean }
  dynamicPatterns?: DynamicPattern[]
  bareAliases?: Array<{ word: string; key: string; value: string }>
  options?: OptionGroup[]
  object?: ObjectDeclaration
}

export interface DynamicPattern {
  source: string
  resolution: Array<{ key: string; value: string }>
}

/** True when the picker offers this entry: not a component (inserted at the cursor) and not opted out. */
export function isPickerEligible(entry: Pick<LayoutDef, 'kind' | 'pickerEligible'>): boolean {
  return entry.kind !== 'component' && entry.pickerEligible !== false
}

export const systemTokens = ['id', 'tags', 'from', 'clonedFrom'] as const

/**
 * Finite compiler vocabularies that are registry truth but are not picker choices.
 * Keep these separate from OptionGroups: adding a token here validates authored input without
 * manufacturing an option surface.
 */
export const FINITE_VALUE_TOKENS = [
  'role=opening',
  'role=ending',
  'role=section-title',
  'role=subsection-title',
  'role=content',
  'role=linking'
] as const

export interface OpenPatternToken {
  key: string
  /** Valued open forms, or a value-free presence declaration for a compiler-read legacy flag. */
  form: 'equals' | 'colon' | 'bare'
  /** Regex the VALUE must match; absent only for a value-free bare declaration. */
  pattern?: string
  description: string
  /** Why this key has no finite UI vocabulary (the options-parity justification). */
  justification: string
}

/** A slide id as `{id=…}` accepts it; `{results=…}` names a slide by the same class (fix round S3). */
const SLIDE_ID_PATTERN = '[A-Za-z0-9-]+'

export const OPEN_PATTERN_TOKENS: OpenPatternToken[] = [
  { key: 'pollselections', form: 'equals', pattern: '[1-9][0-9]*', description: 'Maximum options per multiple-choice answer.', justification: 'Positive integer configured in poll controls.' },
  { key: 'pollsubmissions', form: 'equals', pattern: '[1-9][0-9]*|unlimited', description: 'Free-text submissions per participant.', justification: 'Positive integer or unlimited configured in poll controls.' },
  { key: 'id', form: 'equals', pattern: SLIDE_ID_PATTERN, description: 'Stable slide identity.', justification: 'System-managed stable slide identity.' },
  { key: 'tags', form: 'equals', pattern: '[^\\s]+', description: 'Comma-separated author tags.', justification: 'Author metadata managed by the tag picker.' },
  { key: 'reactions', form: 'equals', pattern: '[^,]+(?:,[^,]+)*', description: 'The slide’s reactions: off, registered names, or quoted custom labels, at most four.', justification: 'A list of registered reaction names or free custom labels, written by the Inspector’s Audience section (compiler/scripts/lib/reaction-sets.mjs).' },
  { key: 'from', form: 'equals', pattern: '.+', description: 'Provenance of an adopted slide.', justification: 'System provenance for adopted slides.' },
  { key: 'clonedFrom', form: 'equals', pattern: '.+', description: 'Provenance of a cloned slide.', justification: 'System provenance for cloned slides.' },
  { key: 'model', form: 'equals', pattern: '.+', description: 'Model name shown by the chat and agent-terminal layouts.', justification: 'Free display text for the simulated model picker or status line.' },
  { key: 'window-title', form: 'equals', pattern: '.+', description: 'Title-bar text of the terminal layouts.', justification: 'Free display text for the simulated terminal window.' },
  { key: 'icon', form: 'equals', pattern: '.+', description: 'Icon payload chosen by the icon picker.', justification: 'Free icon payload chosen by the icon picker.' },
  { key: 'kicker', form: 'equals', pattern: '.+', description: 'Authored kicker text.', justification: 'Free authored display text.' },
  { key: 'remind', form: 'equals', pattern: '.+', description: 'Presenter reminder text.', justification: 'Free presenter-reminder text.' },
  { key: 'remind-at', form: 'equals', pattern: '.+', description: 'Reminder wall-clock time.', justification: 'Free wall-clock time for a presenter reminder.' },
  { key: 'remind-in', form: 'equals', pattern: '.+', description: 'Reminder relative duration.', justification: 'Free relative duration for a presenter reminder.' },
  { key: 'countdown', form: 'equals', pattern: '.+', description: 'Countdown duration (30s, 3min, 1:30).', justification: 'Free countdown duration; the compiler validates and warns countdown-unparsed.' },
  { key: 'timer', form: 'equals', pattern: '.+', description: 'Section timer duration (10min, 10m, 1:30).', justification: 'Free section-timer duration; the compiler validates and warns section-timer-unparsed.' },
  { key: 'countdown-style', form: 'equals', pattern: 'digits|bar', description: 'Countdown rendering style.', justification: 'Generated by the countdown dynamic trigger.' },
  { key: 'blocks', form: 'colon', pattern: '\\d+x\\d+', description: 'Grid rows-by-columns, e.g. 3x3.', justification: 'Free RxC grid dimensions.' },
  { key: 'polltop', form: 'equals', pattern: '\\d+', description: 'Exact number of choices to rank.', justification: 'Author chooses an integer bounded by the number of poll options; the compiler validates the range.' },
  { key: 'cols', form: 'equals', pattern: '\\d+', description: 'Column count.', justification: 'Free column count; bare {2col}/{3col} resolve here.' },
  { key: 'palette', form: 'equals', pattern: '.+', description: 'Legacy slide-level palette escape hatch.', justification: 'Deck settings owns the UI.' },
  { key: 'centre', form: 'equals', pattern: '.+', description: 'Diagram centre label.', justification: 'Free diagram centre label text.' },
  { key: 'center', form: 'equals', pattern: '.+', description: 'US-spelling alias for centre.', justification: 'US-spelling alias for the free diagram centre label.' },
  { key: 'curve', form: 'equals', pattern: 'sigmoid', description: 'Conceptual S-curve layout.', justification: 'Legacy chart-shape alias retained for source compatibility.' },
  { key: 'titlestyle', form: 'equals', pattern: '.+', description: 'Compiler-internal title-rail style.', justification: 'Emitted by the registered sidebar trigger.' },
  { key: 'results', form: 'equals', pattern: `${SLIDE_ID_PATTERN}(?:/${SLIDE_ID_PATTERN})?`, description: 'A talk slide that shows the answers of the named step: a pre-work step of the talk (its slide id), or a work-file step as <file id>/<step id>.', justification: 'Names a step of the talk’s own pre-work section by its slide id, or a step of a work file as <file id>/<step id>; the Inspector’s Results section picks it from the steps (compiler/scripts/lib/prework.mjs parseResultsToken).' }
]

/**
 * Layouts whose body is ONE structured object (a chart, a table, a diagram, a code block, an
 * equation) or a wall of media — never copy that a media block could sit beside. The compiler's
 * media slot (ADR-0023 §3, compiler/scripts/lib/slot-composition.mjs) can never compose on these:
 * `slotCompositionFor` needs at least one non-media copy block, and these bodies have none.
 * `table` is listed like any other structured body; it re-declares Media placement as its OWN
 * option, and a layout's own declaration applies by construction whatever the global rule says.
 * The four structural layouts (own title regime) are excluded by regime instead, not by name.
 */
const STRUCTURED_BODY_LAYOUTS = [
  'barchart', 'carousel', 'chart', 'code', 'conceptmap', 'cycle', 'equation', 'flow', 'grid',
  'image-grid', 'linechart', 'mermaid', 'mindmap', 'orgchart', 'piechart', 'process',
  'pyramid', 'sigmoid', 'smartart', 'stats', 'steps', 'svg', 'system-map', 'table',
  'table-outline', 'timeline', 'timetable'
] as const

/**
 * Layouts whose body renders authored PARAGRAPHS, so a wholly bold paragraph can become the
 * ADR-0023 §4 claim and the claim-style choice is real. Charts, tables, diagrams, code and the
 * media wall render no paragraph at all; `quote` and `image-quote` render their body AS the
 * quotation (ADR-0023 §5 promotes the paragraph), so neither carries a claim either.
 * `statement` is not listed: a statement slide has ONE set of options (ADR-0028 §10, Statement
 * treatment below), which also reads the claim vocabulary — {claim=bar} is Bar, {claim=plain} the
 * Default. `stmt-list` stays: its statement column IS the claim, so Plain / Bar apply to it.
 */
const PROSE_BODY_LAYOUTS = [
  'cards', 'columns', 'compare', 'contrast', 'copy-visual', 'cta-screenshots', 'image-claim',
  'links', 'list', 'list-visual', 'media', 'stmt-list', 'timeline-visual', 'trace',
  'trace-dialogue'
] as const

/** Every layout that paints a title of its own, i.e. everything but the structural posters. */
const TITLED_REGIMES = ['sidebar', 'top', 'hidden'] as const

/** Every poll type: the selection that makes the poll-behaviour groups mean anything. */
const POLL_TYPE_TOKENS = [
  'poll=single', 'poll=multiple', 'poll=open', 'poll=ranking', 'poll=rating', 'poll=categorisation', 'poll=board'
] as const
/**
 * The poll types that collect answers whose results can be held back. A board (ADR-0032) shows
 * cards as they arrive, so result visibility is not one of its settings.
 */
const ANSWER_POLL_TYPE_TOKENS = POLL_TYPE_TOKENS.filter((token) => token !== 'poll=board')
/** A board's settings (ADR-0032 §2): written after `{poll=board}` in this order, never after the id. */
// The five section lead colours of the Ocean look (compiler/scripts/lib/section-leads.mjs SECTION_LEADS): name, label,
// swatch, description.
const SECTION_COLOUR_CHOICES: Array<[string, string, string, string?]> = [
  ['blue', 'Blue', '#1273C4'],
  ['amber', 'Amber', '#FF9F1C'],
  ['deep-blue', 'Deep blue', '#0D5A9E'],
  ['light', 'Light', '#F2F4F7', 'White grounds with Ocean type'],
  ['light-amber', 'Light with amber', '#FFE2BA', 'White grounds, an amber disc, Deeper Ocean type']
]

export function sectionColourChoices(palette = ''): OptionValue[] {
  const name = palette.toLowerCase()
  const accents = name === 'forest'
    ? { main: 'Green', mainHex: '#0F766E', deep: 'Deep green', deepHex: '#0A5650' }
    : name === 'slate'
      ? { main: 'Slate', mainHex: '#334155', deep: 'Deep slate', deepHex: '#1E293B' }
      : null
  return [
    { token: '', label: 'Rotation', description: 'The colour the talk’s rotation gives this section' },
    ...SECTION_COLOUR_CHOICES.map(([value, label, swatch, description]) => {
      const token = `section-colour=${value}`
      if (accents) {
        if (value === 'blue') return { token, label: accents.main, swatch: accents.mainHex }
        if (value === 'deep-blue') return { token, label: accents.deep, swatch: accents.deepHex }
        if (value === 'light') description = `White grounds with ${accents.main.toLowerCase()} type`
        if (value === 'light-amber') description = `White grounds, an amber disc, ${accents.deep.toLowerCase()} type`
      }
      return { token, label, swatch, ...(description ? { description } : {}) }
    })
  ]
}

const BOARD_SETTING_KEYS = ['poll', 'limit', 'length', 'cards', 'names', 'closes'] as const
/**
 * A title look applies where the title is drawn at the top: the layouts whose regime is `top`. (A
 * sidebar-regime layout forced up with {titletop} still takes a typed {titlelook=…} and the talk
 * default; the Inspector does not offer it there, so the look does not nest under Placement.)
 */
const TOP_TITLE_LOOK: OptionApplicability = { titleRegimes: ['top'] }
const BOARD_ONLY: OptionApplicability = { titleRegimes: TITLED_REGIMES, requiresTokens: { 'poll-type': ['poll=board'] } }
/** A pre-work step's tokens (ticket 08): written after the step's kind ({poll=…}/{check}/{task}), before the id. */
const PREWORK_STEP_KEYS = ['poll', 'check', 'task', 'readonly', 'minutes', 'noask', 'local'] as const

// ADR-0011: every choosing surface consumes these values and writes their exact tokens.
// ADR-0020 §5: each group declares WHERE it is relevant; options.ts interprets, never decides.
// The slide tokens that give the plain top title (the compiler's PLAIN_TITLE_LOOKS, title-look.mjs).
const PLAIN_TITLE_LOOK_TOKENS = ['titlelook=default', 'titlelook=full', 'titlelook=plain', 'titlelook=none', 'titlelook=off']

export const GLOBAL_OPTION_GROUPS: OptionGroup[] = [
  {
    key: 'background',
    label: 'Slide background',
    preview: 'segmented',
    section: 'slide',
    // Every slide has a paper, structural posters included.
    appliesTo: {},
    values: [
      { token: '', label: 'Auto', description: 'Use the normal paper background' },
      { token: 'bg=cobalt', label: 'Cobalt', swatch: '#e8eefc' },
      { token: 'bg=emerald', label: 'Emerald', swatch: '#e4f3ee' },
      { token: 'bg=vermilion', label: 'Vermilion', swatch: '#fcece3' },
      { token: 'bg=forest', label: 'Forest', swatch: '#e4f3ee' }
    ]
  },
  {
    key: 'container-mode',
    label: 'Container mode',
    preview: 'segmented',
    section: 'slide',
    // The pre-ADR-0020 rule, now data: a `##` section is a container by construction, and any
    // heading with child slides can sequence them.
    appliesTo: { anyOf: [{ headingLevels: [2] }, { requiresChildren: true }] },
    values: [
      { token: '', label: 'One after another', description: 'Show child slides in outline order' },
      { token: 'carousel', label: 'Carousel', description: 'Step through child slides one at a time' },
      { token: 'contents', label: 'Contents', description: 'Show child slides as a contents rail' },
      { token: 'grid-linear', label: 'Grid', description: 'Show the child grid and step through it in order' },
      { token: 'grid-zoom', label: 'Grid, zooming in', description: 'Show the child grid and zoom into each child' }
    ]
  },
  {
    key: 'title-placement',
    label: 'Title placement',
    sectionLabel: 'Placement',
    preview: 'segmented',
    section: 'title',
    // ADR-0023 §2: a structural poster (`own`) composes its whole stage, and a `hidden` layout
    // (quote, compare, image-quote) has no placement to choose — only Title display's Show.
    appliesTo: { titleRegimes: ['sidebar', 'top'] },
    values: [
      { token: '', label: 'Auto', description: "Use the layout's own title placement" },
      { token: 'titletop', label: 'Top', altTokens: ['title=top'], description: 'Force the top-title treatment' },
      { token: 'notitle', label: 'Hidden', altTokens: ['title=off', 'title=none', 'title=hide'], description: 'Hide the on-slide title while keeping navigation text' },
      { token: 'sidebar', label: 'Sidebar', description: 'Solid tint title panel' },
      { token: 'split=30', label: '30', description: 'Put the title in a 30% left rail' },
      { token: 'split=35', label: '35', description: 'Put the title in a 35% left rail' },
      { token: 'split=40', label: '40', description: 'Put the title in a 40% left rail' },
      { token: 'split=50', label: '50', description: 'Put the title in a 50% left rail' }
    ]
  },
  {
    key: 'title-display',
    label: 'Title display',
    sectionLabel: 'Display',
    preview: 'segmented',
    section: 'title',
    // Anything but a structural poster can show or quieten its heading.
    appliesTo: { titleRegimes: TITLED_REGIMES },
    // RETIRED VALUE (ADR-0023 §2a, 2026-09-12): `title=compact` is no longer a choice. Ticket 2
    // abolished the compact kicker-title form, so the token renders as the layout's own regime;
    // it stays in the compiler dictionary as a legacy alias (old decks must not start erroring)
    // and the compiler answers it with the `retired-title-compact` hint.
    dictionaryTokens: ['title=compact'],
    values: [
      { token: '', label: 'Layout default', altTokens: ['title=compact'], description: 'Use the layout’s normal title treatment' },
      { token: 'title=show', label: 'Show', description: 'Restore a full visible heading on title-quiet layouts' }
    ]
  },
  {
    // 0.37 ticket 04: the look of a TOP title. Named `titlelook`, never `title_style` (the opening
    // poster variant) or `titlestyle` (the retired sidebar stamp). Slide redesign (0.39): the three looks
    // sit at the slide edge. The Kicker is a sentence-case typewriter line led by a long line from the
    // edge; Label is a straight sticky note with a thick accent line; Tab is an index tab hanging from
    // the top edge (soft or strong, see `title-look-tone`). A talk-wide look is the deck's `title_look:` setting,
    // a section's is `sections:` → `titlelook:`; a slide's own token wins over both.
    key: 'title-look',
    label: 'Title look',
    sectionLabel: 'Look',
    preview: 'segmented',
    section: 'title',
    appliesTo: TOP_TITLE_LOOK,
    // 0.41 (ADR-0039): a talk with no `title_look:` draws the index tab, so the slide's unwritten
    // look is usually Tab (the Inspector lights the inherited look). `titlelook=default` (or `full`)
    // pins a slide to the plain title against a section or talk default: choosing Full on a slide
    // that inherits another look writes it (OptionCommitContext.inheritedTitleLook).
    // `titlelook=intro-then-none`: the section card shows its title; the slides after it show none.
    // `titlelook=tab-strip` (0.41 ticket 03): a row of pills naming the section's slides, current one filled.
    // Every plain spelling the compiler accepts (PLAIN_TITLE_LOOKS in title-look.mjs: default, full,
    // plain, none, off) reads as Full and is replaced when another look is chosen.
    dictionaryTokens: [...PLAIN_TITLE_LOOK_TOKENS],
    values: [
      { token: '', label: 'Full', description: 'The plain top title', altTokens: [...PLAIN_TITLE_LOOK_TOKENS] },
      { token: 'titlelook=kicker', label: 'Kicker', description: 'A typewriter line in the section colour, led by a long line from the slide edge' },
      { token: 'titlelook=label', label: 'Label', description: 'A straight sticky note flush with the slide edge, with a thick coloured line on its left' },
      { token: 'titlelook=tab', label: 'Index tab', description: 'An index tab hanging from the top edge, flush with the left slide edge (the default)' },
      { token: 'titlelook=tab-strip', label: 'Tab strip', description: 'A row of pills naming the section’s slides, the current one filled' },
      { token: 'titlelook=intro-then-none', label: 'Intro then none', description: 'The section card introduces the topic; the slides after it have no title' }
    ]
  },
  {
    // The colour of a Tab. Strong (the full section colour, white text) is the default and stores no
    // token; soft is a deeper light shade with dark text. Only a Tab has a tone; nests under Look.
    // `titlelook-at` (the old Kicker placement) is accepted and ignored: the Kicker always sits at the
    // slide edge now, so it has no button, only dictionary vocabulary.
    key: 'title-look-tone',
    label: 'Tab tone',
    sectionLabel: 'Tab tone',
    preview: 'segmented',
    section: 'title',
    appliesTo: { ...TOP_TITLE_LOOK, requiresTokens: { 'title-look': ['titlelook=tab'] } },
    dictionaryTokens: ['titlelook-tone=strong', 'titlelook-at=normal', 'titlelook-at=edge', 'titlelook-at=top-edge', 'titlelook-at=top'],
    values: [
      // An explicit {titlelook-tone=strong} is the same button: written only to pin a slide against
      // a soft tone set by its section, `defaults:` or `title_look_tone:` (OptionCommitContext.inheritedTitleTone).
      { token: '', label: 'Strong', description: 'The full section colour with white text', altTokens: ['titlelook-tone=strong'] },
      { token: 'titlelook-tone=soft', label: 'Soft', description: 'A light shade of the section colour with dark text' }
    ]
  },
  {
    // Plain view ticket 07 (spec T14): where a title's icon sits. The icon itself is the open
    // `{icon=…}` token on the heading; with no icon written this option draws nothing. Before is
    // the default and stores no token; any other written value reads as Before and warns as an
    // unresolved trigger. A structural poster composes its own stage, so it is not offered there.
    key: 'title-icon',
    label: 'Title icon',
    sectionLabel: 'Icon',
    preview: 'segmented',
    section: 'title',
    appliesTo: { titleRegimes: TITLED_REGIMES },
    values: [
      { token: '', label: 'Before', description: 'The icon sits before the title, on its first line' },
      { token: 'title-icon=above', label: 'Above', description: 'The icon sits above the title' }
    ]
  },
  {
    key: 'font-body',
    label: 'Body size',
    preview: 'segmented',
    section: 'slide',
    // The ADR-0005 type scale is a property of the stage, not of a layout. Declared here — ahead
    // of Media placement — so the T32 Slide section reads in the sheet's order: Background, Body
    // size, Media, Section label. Declaration order IS the section's render order.
    appliesTo: {},
    values: [
      { token: 'font-body=xs', label: 'XS' },
      { token: 'font-body=s', label: 'S' },
      { token: '', label: 'M' },
      { token: 'font-body=l', label: 'L' },
      { token: 'font-body=xl', label: 'XL' }
    ]
  },
  {
    key: 'page-width',
    label: 'Page width',
    sectionLabel: 'Page',
    preview: 'segmented',
    section: 'slide',
    // 0.38 ticket 13: the share of the slide's width an embedded page takes beside body text.
    // Nothing stored = 70 (the compiler's default); the stored value only selects one of three
    // fixed CSS rules (media.css, keyed on data-embed-split).
    appliesTo: { embedBesideText: true },
    // The compiler's own key for {page-NN} (resolution of the page-70 entry); like `split` for the sidebar.
    dictionaryTokens: ['embedsplit=60', 'embedsplit=70', 'embedsplit=80'],
    values: [
      { token: 'page-60', label: '60%', description: 'The page takes 60% of the width, the text 40%' },
      { token: '', label: '70%', description: 'The page takes 70% of the width, the text 30% (default)', altTokens: ['page-70'] },
      { token: 'page-80', label: '80%', description: 'The page takes 80% of the width, the text 20%' }
    ]
  },
  {
    key: 'media-placement',
    label: 'Media placement',
    sectionLabel: 'Media',
    preview: 'segmented',
    section: 'slide',
    // ADR-0023 §3: the media slot composes on the four inferred beside layouts, on a cards gallery
    // with leading media, and on ANY layout carrying an authored {image=left|right} — so the group
    // is offered everywhere the body can hold copy AND media, and withheld only where it cannot.
    appliesTo: { titleRegimes: TITLED_REGIMES, excludeLayouts: STRUCTURED_BODY_LAYOUTS },
    dictionaryTokens: [
      'media=left', 'media=right',
      'align=top', 'align=center', 'align=centre', 'align=middle'
    ],
    values: [
      { token: '', label: 'Auto', description: 'Use the frame or layout default' },
      { token: 'image=left', label: 'Left', description: 'Place the media slot left of the copy' },
      { token: 'image=right', label: 'Right', description: 'Place the media slot right of the copy' },
      { token: 'image=above', label: 'Above', description: 'Place the media slot above the copy' }
    ]
  },
  {
    key: 'section-label',
    label: 'Section label',
    preview: 'segmented',
    section: 'slide',
    // The corner label names the section a CONTENT slide sits in; a structural poster either is
    // that divider or precedes every section.
    appliesTo: { titleRegimes: TITLED_REGIMES },
    dictionaryTokens: ['section=on', 'section=show', 'section=none', 'section=hide'],
    values: [
      { token: '', label: 'Auto', description: 'Use the section or talk default' },
      { token: 'section=corner', label: 'Corner', description: 'Show the section name in the top-right corner' },
      { token: 'section=off', label: 'Off', description: 'Hide the section name on this slide' }
    ]
  },
  {
    key: 'claim-style',
    label: 'Claim style',
    preview: 'segmented',
    // ADR-0023 §4: the claim IS a wholly bold paragraph, so the choice exists exactly where the
    // body renders authored paragraphs.
    appliesTo: { layouts: PROSE_BODY_LAYOUTS },
    values: [
      { token: '', label: 'Follows the talk', description: 'Use the talk’s claim style (plain unless the frontmatter sets one)' },
      { token: 'claim=plain', label: 'Plain', description: 'Set a wholly bold paragraph one type step larger, in ink, with no bar' },
      { token: 'claim=bar', label: 'Bar', description: 'Keep the claim at body size and mark it with a section-accent bar at the left' }
    ]
  },
  {
    key: 'screenshot-row',
    label: 'Screenshot row',
    sectionLabel: 'Screenshots',
    preview: 'segmented',
    section: 'slide',
    // ADR-0033 §4: two or three images in a row stay ONE row. The choice exists where such a row
    // does: an image grid, or a media-only slide (its consecutive images form the row).
    appliesTo: { layouts: ['image-grid', 'media'] },
    values: [
      { token: '', label: 'Follows the talk', description: 'Use the talk’s screenshot treatment (window frames unless the frontmatter sets one)' },
      { token: 'screenshots=frames', label: 'Window frames', description: 'Each image in a light app window, cropped from its top-left so it stays crisp' },
      { token: 'screenshots=fanned', label: 'Fanned', description: 'Prints with a white border, turned a few degrees and overlapping' }
    ]
  },
  {
    key: 'screenshot-list',
    label: 'Screenshots beside a list',
    sectionLabel: 'Screenshots',
    preview: 'segmented',
    section: 'slide',
    // ADR-0033 §4: a list whose lines each carry a screenshot (two or three, one short line each).
    appliesTo: { layouts: ['list-visual'] },
    values: [
      { token: '', label: 'Follows the talk', description: 'Use the talk’s arrangement (beside lines unless the frontmatter sets one)' },
      { token: 'shotlist=beside', label: 'Beside lines', description: 'Each screenshot as an equal thumbnail beside its line, cropped from its top-left and framed' },
      { token: 'shotlist=stacked', label: 'Stacked', description: 'Each screenshot above its caption, side by side in one row' }
    ]
  },
  {
    key: 'narrow-columns',
    label: 'Narrow columns',
    preview: 'segmented',
    section: 'slide',
    // ADR-0033 §5: only a list (cards beside a rail) and an icon row have columns that can fall under
    // 22cqw and change shape. Every other layout draws its columns as authored.
    appliesTo: { layouts: ['list', 'iconrow'] },
    values: [
      { token: '', label: 'Follows the talk', description: 'Use the talk’s setting (on unless the frontmatter says narrow_columns: off)' },
      { token: 'narrowcols=on', label: 'Reshape', description: 'Columns under 22cqw change shape: icon rows wrap to rows of three, cards become icon rows' },
      { token: 'narrowcols=off', label: 'Keep', description: 'Keep the columns as they are, however narrow' }
    ]
  },
  {
    key: 'arrival-mode',
    label: 'Points appear',
    sectionLabel: 'Points appear',
    preview: 'segmented',
    section: 'steps',
    // Beats are made of blocks, list items or child slides, and any heading can carry them —
    // including a `##` section stepping through its children — so arrival mode stays universal.
    appliesTo: {},
    dictionaryTokens: ['mode=reveal', 'mode=focus', 'reveal=steps'],
    values: [
      { token: '', label: 'All at once' },
      { token: 'reveal', label: 'One by one', description: 'Reveal content one beat at a time' },
      { token: 'focus', label: 'Focus', description: 'Focus each beat, dimming the rest' },
      { token: 'group', label: 'In groups', description: 'Reveal a list as one beat' }
    ]
  },
  {
    key: 'stepping',
    label: 'Steps on Next',
    preview: 'segmented',
    section: 'steps',
    // {nostep} answers arrival mode and a sticky presenter mode alike; universal for the same
    // reason arrival mode is.
    appliesTo: {},
    values: [
      { token: '', label: 'Auto' },
      { token: 'nostep', label: 'No steps', description: 'Disable stepping on this slide' }
    ]
  },
  {
    key: 'image-steps',
    label: 'Step through images',
    preview: 'segmented',
    section: 'steps',
    // 0.38 ticket 03 (ADR-0034): any slide can carry images, so the choice is universal, as arrival
    // mode is. The runtime decides whether there is anything to step through.
    appliesTo: {},
    values: [
      { token: '', label: 'Follows the talk', description: 'Use the talk’s setting (off unless the frontmatter says image_steps: true)' },
      { token: 'image-steps', label: 'On', description: 'Next shows each image on this slide enlarged in turn, then the whole slide again' },
      { token: 'no-image-steps', label: 'Off', description: 'Next goes straight on; Z still enlarges an image by hand' }
    ]
  },
  {
    key: 'emphasis-steps',
    label: 'Emphasis appears on Next',
    preview: 'segmented',
    section: 'steps',
    // 0.38 ticket 02: any slide can carry bold, underline, strikethrough or highlight in its body,
    // so the choice is universal, as arrival mode is. A slide with none steps exactly as before.
    appliesTo: {},
    values: [
      { token: '', label: 'Off', description: 'Emphasis shows as soon as the slide does' },
      { token: 'emphasis-steps', label: 'On', description: 'Bold, underline, strikethrough and highlight on this slide each appear on a press of Next, in reading order' }
    ]
  },
  {
    key: 'font-title',
    label: 'Title size',
    sectionLabel: 'Size',
    preview: 'segmented',
    section: 'title',
    // Every slide has a title in the deck navigation even when the stage hides it.
    appliesTo: {},
    values: [
      { token: 'font-title=xs', label: 'XS' },
      { token: 'font-title=s', label: 'S' },
      { token: '', label: 'M' },
      { token: 'font-title=l', label: 'L' },
      { token: 'font-title=xl', label: 'XL' }
    ]
  },
  {
    key: 'poll-type',
    label: 'Poll type',
    sectionLabel: 'Type',
    preview: 'segmented',
    section: 'poll',
    // A structural poster carries no answerable content; every other slide can become a poll.
    appliesTo: { titleRegimes: TITLED_REGIMES },
    values: [
      { token: '', label: 'None', description: 'This slide is not a poll' },
      { token: 'poll=single', label: 'Single choice', description: 'Let each audience member choose one list item' },
      { token: 'poll=multiple', label: 'Multiple choice', description: 'Let each audience member choose one or more list items' },
      { token: 'poll=open', label: 'Open response', description: 'Collect free-text responses instead of list choices' },
      { token: 'poll=ranking', label: 'Ranking', description: 'Rank all list items, or exactly polltop choices' },
      { token: 'poll=rating', label: 'Rating', description: 'Rate each list item with labels from [scale: …]' },
      { token: 'poll=categorisation', label: 'Categorisation', description: 'Assign each list item a label from [categories: …]' },
      { token: 'poll=board', label: 'Board', description: 'Collect short cards in the columns the slide list names' }
    ]
  },
  {
    key: 'poll-skip',
    label: 'Skipped poll rows',
    preview: 'segmented',
    // Only rating and categorisation have per-row answers that could be skipped.
    appliesTo: {
      titleRegimes: TITLED_REGIMES,
      requiresTokens: { 'poll-type': ['poll=rating', 'poll=categorisation'] }
    },
    values: [
      { token: '', label: 'Required', description: 'Require an answer for every rating or categorisation row (default)' },
      { token: 'pollskip=false', label: 'Required', description: 'Require an answer for every rating or categorisation row' },
      { token: 'pollskip=true', label: 'Allow skipping', description: 'Allow an explicit skip for rating or categorisation rows' }
    ]
  },
  {
    key: 'poll-results',
    label: 'Poll results',
    sectionLabel: 'Results',
    preview: 'segmented',
    section: 'poll',
    // There is nothing to reveal until the slide is a poll of some type.
    appliesTo: {
      titleRegimes: TITLED_REGIMES,
      requiresTokens: { 'poll-type': ANSWER_POLL_TYPE_TOKENS }
    },
    values: [
      { token: '', label: 'Live', description: 'Show results to the audience as votes arrive (default)' },
      { token: 'pollresults=live', label: 'Live', description: 'Show results to the audience as votes arrive' },
      { token: 'pollresults=held', label: 'Held', description: 'Record votes privately until the presenter reveals results' }
    ]
  },
  // ── Board settings (ADR-0032 §2–3, §7; round-3 A4): the default is the empty token, never written;
  // the default's own spelling stays legal (dictionaryTokens). The Inspector's Board section renders
  // these rows under its Settings heading; every other surface reads them like any poll group.
  {
    key: 'board-limit', label: 'Big screen shows', preview: 'segmented', section: 'poll',
    appliesTo: BOARD_ONLY, anchorKeys: BOARD_SETTING_KEYS, dictionaryTokens: ['limit=24'],
    values: [
      { token: 'limit=12', label: '12', description: 'Up to 12 cards on the big screen' },
      { token: '', label: '24', description: 'Up to 24 cards on the big screen (default)' },
      { token: 'limit=36', label: '36', description: 'Up to 36 cards on the big screen' },
      { token: 'limit=all', label: 'All', description: 'Every card on the big screen' }
    ]
  },
  {
    key: 'board-length', label: 'Card length', preview: 'segmented', section: 'poll',
    appliesTo: BOARD_ONLY, anchorKeys: BOARD_SETTING_KEYS, dictionaryTokens: ['length=140'],
    values: [
      { token: 'length=60', label: '60', description: 'Cards of up to 60 characters' },
      { token: 'length=100', label: '100', description: 'Cards of up to 100 characters' },
      { token: '', label: '140', description: 'Cards of up to 140 characters (default)' },
      { token: 'length=200', label: '200', description: 'Cards of up to 200 characters' }
    ]
  },
  {
    key: 'board-cards', label: 'Cards per phone', preview: 'segmented', section: 'poll',
    appliesTo: BOARD_ONLY, anchorKeys: BOARD_SETTING_KEYS, dictionaryTokens: ['cards=5'],
    values: [
      { token: 'cards=1', label: '1', description: 'One card per phone' },
      { token: 'cards=3', label: '3', description: 'Up to 3 cards per phone' },
      { token: '', label: '5', description: 'Up to 5 cards per phone (default)' },
      { token: 'cards=10', label: '10', description: 'Up to 10 cards per phone' }
    ]
  },
  {
    key: 'board-names', label: 'Names', preview: 'segmented', section: 'poll',
    appliesTo: BOARD_ONLY, anchorKeys: BOARD_SETTING_KEYS, dictionaryTokens: ['names=off', 'names=optional'],
    values: [
      { token: '', label: 'Off', description: 'Cards carry no names (default)' },
      { token: 'names', label: 'Optional', description: 'A participant may add a name; only you see it', altTokens: ['names=optional'] }
    ]
  },
  {
    key: 'board-closes', label: 'Left open, closes', preview: 'segmented', section: 'poll',
    appliesTo: BOARD_ONLY, anchorKeys: BOARD_SETTING_KEYS, dictionaryTokens: ['closes=7d'],
    values: [
      { token: 'closes=1d', label: '1 day', description: 'A board left open closes after 1 day' },
      { token: '', label: '7 days', description: 'A board left open closes after 7 days (default)' },
      { token: 'closes=30d', label: '30 days', description: 'A board left open closes after 30 days' }
    ]
  },
  // ── Pre-work steps (ADR-0032 amendment point 5, round-2 E1–E3; ticket 08): a step of the talk's
  // `{prework}` section. The Inspector's "Before the Run" section renders these rows; the
  // default is the empty token, never written.
  {
    // Fix round: a bare {task} asks for Mark as done (the locked drawing E3); {readonly} opts out.
    key: 'prework-participants', label: 'Participants', preview: 'segmented', section: 'prework',
    appliesTo: { preworkKinds: ['task'] }, anchorKeys: PREWORK_STEP_KEYS,
    values: [
      { token: '', label: 'Mark as done', description: 'Participants tick the task off when they have done it (default)' },
      { token: 'readonly', label: 'Read only', description: 'Participants read the task; nothing to tick' }
    ]
  },
  {
    key: 'prework-minutes', label: 'Time it takes', preview: 'segmented', section: 'prework',
    appliesTo: { preworkKinds: ['task'] }, anchorKeys: PREWORK_STEP_KEYS, dictionaryTokens: ['minutes=10'],
    values: [
      { token: 'minutes=5', label: '5 min', description: 'About 5 minutes' },
      { token: '', label: '10 min', description: 'About 10 minutes (default)' },
      { token: 'minutes=20', label: '20 min', description: 'About 20 minutes' },
      { token: 'minutes=30', label: '30 min', description: 'About 30 minutes' }
    ]
  },
  {
    key: 'prework-ask', label: 'Questions about it', preview: 'segmented', section: 'prework',
    appliesTo: { preworkKinds: ['slide', 'check', 'question', 'task'] }, anchorKeys: PREWORK_STEP_KEYS,
    values: [
      { token: '', label: 'On', description: 'Participants can ask about this step (default)' },
      { token: 'noask', label: 'Off', description: 'Participants cannot ask about this step' }
    ]
  },
  {
    // 2026-10-19 prework-responses design: where a step's answer goes. Sent to you is the default and
    // never written; Local only writes {local}. A slide or video has no answer, so the group skips it.
    key: 'prework-route', label: 'Where this answer goes', preview: 'segmented', section: 'prework',
    appliesTo: { preworkKinds: ['check', 'question', 'task'] }, anchorKeys: PREWORK_STEP_KEYS,
    values: [
      { token: '', label: 'Sent to you', description: 'The answer travels to you like a live question, without a name (default)' },
      { token: 'local', label: 'Local only', description: 'The answer stays on the participant\'s phone; you never see it' }
    ]
  },
  {
    key: 'pollselections', label: 'Select up to', numberKey: 'pollselections',
    // The pre-ADR-0020 poll rule, now data: a selection cap only means anything on multiple choice.
    appliesTo: { titleRegimes: TITLED_REGIMES, requiresTokens: { 'poll-type': ['poll=multiple'] } },
    values: [{ token: '', label: 'All options', description: 'Allow any number of options in one final answer' }]
  },
  {
    key: 'pollsubmissions', label: 'Submissions per participant', numberKey: 'pollsubmissions', allowUnlimited: true,
    // …and a submission allowance only on open response.
    appliesTo: { titleRegimes: TITLED_REGIMES, requiresTokens: { 'poll-type': ['poll=open'] } },
    values: [
      { token: '', label: 'One (default)', description: 'One final submission per participant' }
    ]
  },
  {
    // Ticket 04 (ADR-0027 amendment §6; round-2 I1–I4): which reactions the phone bar offers on this
    // slide. Every slide has them (title, section and closing slides carry the standard set), so the
    // group applies everywhere. Standard is no token; Choose, Custom and Off write one
    // {reactions=…} token each (reaction-sets.mjs reactionsToken), through the ordinary commit path.
    key: 'reactions', label: 'Reactions', reactionsKey: 'reactions', section: 'audience',
    appliesTo: {},
    values: [
      { token: '', label: 'Standard', description: 'Puzzled by this, Helped me understand and Bookmark (the default)' }
    ]
  },
  {
    // T28 (Dominik, 2026-09-17): HOW an icon list renders. Declared global because the icons
    // can come from two option groups — {iconlist} (the list-style group) or {icons=top} /
    // {icons=all} (the icon-level group) — so the token rule, not a layout name, decides
    // relevance; the iconlist entry adopts this group for its own pickers.
    // T32 (Decision 2A): no section field — the iconlist modifier adopts this group, so it renders
    // in the slide's layout section, nested under List style (the first group its rule reads).
    key: 'iconlist-variant',
    label: 'Icon list treatment',
    preview: 'thumbs',
    sectionLabel: 'Icon treatment',
    appliesTo: {
      anyOf: [
        { requiresTokens: { 'list-style': ['iconlist', 'logolist'] } },
        { requiresTokens: { 'icon-level': ['icons=top', 'icons=all'] } }
      ]
    },
    values: [
      { token: '', label: 'Auto', description: 'Boxes up to three items, a vertical list above that' },
      { token: 'iconlist=boxes', label: 'Boxes', description: 'Hairline card grid with icons, whatever the item count' },
      { token: 'iconlist=list', label: 'List', description: 'Plain icon rows without card chrome or numbers' }
    ]
  },
  {
    // ADR-0028 §6 (Dominik, 2026-09-25): HOW a numbered list draws its number. A numbered list
    // takes the icon-list layout with the number in the icon's box; the mono numeral is the default,
    // plain and styled are the two alternatives. Declared global and adopted by the numbered
    // entry exactly as iconlist-variant is by the iconlist entry, so it nests under List style.
    key: 'number-style',
    label: 'Number style',
    preview: 'segmented',
    sectionLabel: 'Numbers',
    appliesTo: { requiresTokens: { 'list-style': ['numbered'] } },
    // The explicit form of the default is registry vocabulary too (the Doctor stays clean for it);
    // square is its old name, kept as a silent alias and never offered as a picker value.
    dictionaryTokens: ['numbered=mono', 'numbered=square'],
    values: [
      { token: '', label: 'Mono', description: 'A numeral in the accent colour on the first line of its item' },
      { token: 'numbered=plain', label: 'Plain', description: 'The number set like the text, with a full stop' },
      { token: 'numbered=styled', label: 'Styled', description: 'A large light numeral centred on its item' }
    ]
  }
]

/**
 * AI chat and terminal simulation slides ({chat}, {chat-lanes}, {terminal}, {terminal-agent}).
 * The option groups are shared by value: each layout lists the ones that apply to it. Spec:
 * docs/design/2026-10-08-ai-chat-and-terminal-simulation-designs/ai-chat-and-terminal-simulation-locked-spec.md
 * (section 1.3 and "Decisions after lock"). `model=` and `window-title=` are open text, declared in
 * OPEN_PATTERN_TOKENS; `reveal=steps` is the existing arrival-mode alias, `reveal=all` is new.
 */
const SIM_VERSION_GROUP: OptionGroup = {
  key: 'sim-version',
  label: 'Turn format',
  preview: 'segmented',
  values: [
    { token: '', label: 'Legacy labels', description: 'The existing user:, bot: and activity labels' },
    { token: 'sim-version=2', label: 'Activity rows', description: 'Enable turn kind "Label": body, with optional detail; legacy rows keep their behaviour' }
  ]
}
const SIM_REVEAL_GROUP: OptionGroup = {
  key: 'sim-reveal',
  label: 'Reveal',
  preview: 'segmented',
  dictionaryTokens: ['reveal=all'],
  values: [
    { token: '', label: 'All at once', description: 'The whole conversation is on screen on arrival' },
    { token: 'reveal=steps', label: 'Step by step', description: 'One part per press: question, reasoning, context, tool call, answer' }
  ]
}
const SIM_SIZE_GROUP: OptionGroup = {
  key: 'sim-size',
  label: 'Text size',
  preview: 'segmented',
  dictionaryTokens: ['size=compact'],
  values: [
    { token: '', label: 'Compact', description: 'The drawn sizes: a full conversation fits the window' },
    { token: 'size=large', label: 'Large', description: 'Running text at the type floor; long conversations scroll to the latest turn' }
  ]
}
const SIM_SIDEBAR_GROUP: OptionGroup = {
  key: 'sim-sidebar',
  label: 'History sidebar',
  preview: 'segmented',
  dictionaryTokens: ['sidebar=on'],
  values: [
    { token: '', label: 'Shown', description: 'A history sidebar with this slide’s title highlighted' },
    { token: 'sidebar=off', label: 'Hidden', description: 'No sidebar; the conversation recentres' }
  ]
}
const SIM_OPEN_GROUP: OptionGroup = {
  key: 'sim-open',
  label: 'Disclosures',
  preview: 'segmented',
  dictionaryTokens: ['open=none'],
  values: [
    { token: '', label: 'Closed', description: 'Rows, results and extra lines start closed; a click opens them' },
    { token: 'open=all', label: 'Open', description: 'Everything starts open' }
  ]
}
const SIM_STREAM_GROUP: OptionGroup = {
  key: 'sim-stream',
  label: 'Streaming',
  preview: 'segmented',
  dictionaryTokens: ['stream=off'],
  values: [
    { token: '', label: 'Instant', description: 'Each part appears whole' },
    { token: 'stream=on', label: 'Stream', description: 'The answer and reasoning stream in at about 70 tokens a second as they come on screen' }
  ]
}

const LIST_OPTIONS: OptionGroup[] = [{
  key: 'list-style',
  label: 'List style',
  sectionLabel: 'Style',
  preview: 'segmented',
  values: [
    {
      token: '',
      label: 'Plain',
      description: 'Plain bullet list',
      // T32 (Decision 1A): {plainlist} is the authored PLAIN override a deck-wide icons
      // default needs. This one button still writes its canonical '' (follow the deck);
      // the Inspector alone decides to write the alt token when the deck's choice is icons.
      altTokens: ['plainlist']
    },
    { token: 'iconlist', label: 'Icons', description: 'Semantic icon bullets' },
    { token: 'logolist', label: 'Logos', description: 'Use brand-logo bullets where mappings exist' },
    { token: 'numbered', label: 'Numbered', description: 'Numbers in place of icons' },
    { token: 'annotated', label: 'Annotated', description: 'Nested children become right-hand annotations' }
  ]
}, {
  key: 'icon-level',
  label: 'List icons',
  sectionLabel: 'Icons on',
  preview: 'segmented',
  // T28: the real tokens the compiler honours (11-frame.mjs normIcons: top/all/off) are the
  // option's OWN values; dictionaryTokens additionally registers the normaliser's legacy
  // aliases (none/on/yes) so the Doctor stays clean for values the compiler still accepts —
  // the same pattern as section-label's show/hide aliases.
  dictionaryTokens: ['icons=top', 'icons=all', 'icons=off', 'icons=none', 'icons=on', 'icons=yes'],
  values: [
    { token: '', label: 'Auto', description: 'Use the chosen list style' },
    { token: 'icons=top', label: 'Top', description: 'Show icons on top-level list items' },
    { token: 'icons=all', label: 'All', description: 'Show icons on top-level and nested list items' },
    { token: 'icons=off', label: 'Off', description: 'Do not override the chosen list style' }
  ]
}]

export const LAYOUTS: LayoutDef[] = [
  // -- Everyday ---------------------------------------------------------------
  {
    name: 'statement',
    authoring: "Write one paragraph below the trigger. Keep the heading as the slide title.",
    label: 'Statement',
    trigger: '{statement}',
    aliases: [],
    triggerWords: ['statement'],
    kind: 'layout',
    titleRegime: 'sidebar',
    status: 'stable',
    sample: `### One sentence that lands
{statement}

The registry is the product contract.`,
    description: 'Single bold claim beside the title',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'One sentence you want the room to remember.',
    cssModule: 'statement',
    // ADR-0028 §10, ticket 02 (Dominik, 29 Sep): the statement's options are separate choices,
    // each a small segmented control, each its own trigger key — compiler/scripts/lib/
    // statement-options.mjs is the one resolver both the compiler and the Inspector read. The older
    // one-word options ({statement=default|centred|tint|bar|full|poster}, {claim=plain|bar}) stay
    // valid as presets over these choices, and the Inspector lights their mapped values; a write
    // from any control rewrites them as per-dimension tokens (src/shared/statement-options.ts).
    options: [
      {
        key: 'statement-sidebar',
        label: 'Side panel',
        sectionLabel: 'Side panel',
        preview: 'segmented',
        // With no token the sidebar follows the title (a rail beside a painted title, none
        // without). The Inspector offers only the two explicit choices and lights the one the
        // slide renders; the typed surfaces (⌘L, the inline palette) keep Auto to clear the token.
        values: [
          { token: '', label: 'Auto', description: 'Follow the title: a sidebar beside a title, none without' },
          { token: 'statement-sidebar=on', label: 'With side panel', description: 'The coloured title sidebar, with the title in it when there is one' },
          { token: 'statement-sidebar=off', label: 'No side panel', description: 'No sidebar: the statement runs the full width (a title goes to the top)' }
        ]
      },
      {
        key: 'statement-bg',
        label: 'Title style',
        sectionLabel: 'Title style',
        preview: 'segmented',
        // The older one-word options and the retired background and bar values stay registered
        // vocabulary (old talks must not start warning); they map onto the four choices
        // (statement-options.mjs) and are never buttons of their own.
        dictionaryTokens: [
          'statement-bg=tinted', 'statement-bg=halo', 'statement-bg=full', 'statement-bg=none',
          'statement-bar=none', 'statement-bar=left', 'statement-bar=top', 'statement-bar=bottom',
          'statement=default', 'statement=poster', 'statement=centred',
          'statement=tint', 'statement=bar', 'statement=full'
        ],
        values: [
          { token: '', label: 'Tinted', description: 'The whole slide in the sidebar colour (or the slide background you set)', altTokens: ['statement-bg=tinted'] },
          { token: 'statement-bg=rule', label: 'Rule', description: 'The normal page, with a short accent rule above the text' },
          { token: 'statement-bg=strong', label: 'Strong colour', description: 'The whole slide in the sidebar colour at full strength, with white text' },
          // Beside a title panel the lower third is not offered: such a slide renders as Tinted.
          { token: 'statement-bg=lower-third', label: 'Lower third', description: 'The normal page with the bottom third tinted (not offered beside a left title panel)', appliesTo: { titlePanel: false } }
        ]
      },
      {
        key: 'statement-align',
        label: 'Statement alignment',
        sectionLabel: 'Alignment',
        preview: 'segmented',
        dictionaryTokens: ['statement-align=left'],
        values: [
          { token: '', label: 'Aligned', description: 'Lines aligned left', altTokens: ['statement-align=left'] },
          { token: 'statement-align=centred', label: 'Centred', description: 'Centred, balanced lines (beside a sidebar, centred in the content column)' }
        ]
      },
      {
        // The section-accent vocabulary pinned on this one slide: its rail, tint, strong colour and
        // rule take the named palette colour. Swatches as the Section accent choice draws them.
        key: 'statement-colour',
        label: 'Side panel colour',
        preview: 'segmented',
        values: [
          { token: '', label: 'Section', description: "The section's own colour" },
          { token: 'accent=cobalt', label: 'Cobalt', swatch: '#0f4bd8' },
          { token: 'accent=emerald', label: 'Emerald', swatch: '#0a7a5c' },
          { token: 'accent=vermilion', label: 'Vermilion', swatch: '#c2410c' },
          { token: 'accent=forest', label: 'Forest', swatch: '#166534' }
        ]
      }
    ]
  },
  {
    name: 'list',
    authoring: "Write each point as a top-level bullet (- followed by a space). Indent sub-bullets under their parent.",
    label: 'List',
    trigger: '{list}',
    aliases: [],
    triggerWords: ['list'],
    kind: 'layout',
    titleRegime: 'sidebar',
    status: 'stable',
    sample: `### Plain list
{list}

- First point
- Second point
- Third point`,
    description: 'Plain bullet list; the default content layout',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'Any set of points; the default when nothing else fits better.',
    cssModule: 'list',
    options: LIST_OPTIONS
  },
  {
    name: 'iconlist',
    label: 'Icon list',
    trigger: '{iconlist}',
    aliases: ['icons', 'liststyle=icons'],
    triggerWords: ['iconlist','icons'],
    kind: 'modifier',
    resolvesTo: { key: 'liststyle', value: 'icons' },
    status: 'stable',
    sample: `### Icon list
{iconlist}

- Speed {icon=lucide:zap}
- Judgement {icon=lucide:brain}
- Craft {icon=lucide:wrench}`,
    description: 'List styling flag: semantic icon bullets',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'Three to seven short points, each with an icon for what it is.',
    cssModule: 'list',
    // iconlist-variant is declared ONCE in GLOBAL_OPTION_GROUPS (the Inspector must offer it
    // on any list slide whose icons come via {iconlist} or {icons=top}/{icons=all}) and is
    // adopted here so the ⌘L / inline pickers still show it on this entry — the same pattern
    // as table → media-placement.
    options: [...GLOBAL_OPTION_GROUPS.filter((group) => group.key === 'iconlist-variant')]
  },
  {
    name: 'numbered',
    label: 'Numbered list',
    trigger: '{numbered}',
    aliases: ['liststyle=numbers'],
    triggerWords: ['numbered'],
    kind: 'modifier',
    resolvesTo: { key: 'liststyle', value: 'numbers' },
    status: 'stable',
    sample: `### Numbered list
{numbered}

- Plan
- Build
- Verify`,
    description: 'List styling flag: the icon-list layout with numbers in place of icons',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'Points whose order matters, or that you will refer to by number.',
    cssModule: 'list',
    // number-style is declared once in GLOBAL_OPTION_GROUPS and adopted here, the same pattern
    // as iconlist → iconlist-variant.
    options: [...GLOBAL_OPTION_GROUPS.filter((group) => group.key === 'number-style')]
  },
  {
    name: 'quote',
    authoring: "Start each quotation line with >. Put the attribution in a bullet after a blank line.",
    label: 'Quote',
    trigger: '{quote}',
    aliases: [],
    triggerWords: ['quote'],
    dynamicPatterns: [{ source: '^quote-from-text$', resolution: [
      { key: 'layout', value: 'quote' }, { key: 'quoteFromText', value: 'yes' }
    ] }],
    kind: 'layout',
    titleRegime: 'hidden',
    status: 'stable',
    sample: `### Quote
{quote}

> Capability is not the same as judgement.

- Source`,
    description: 'Full-bleed pull quote; no title by default. A source line that links to a post on X, a YouTube video, a paper or a book can show the quote in the source\'s own look.',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'Someone else\'s words, quoted exactly, with who said them: a plain quote, or one styled as a tweet, a video, a book, a paper or a web page.',
    cssModule: 'quote',
    // Quote forms (docs/design/2026-10-11-source-styled-quote-slides, ADR-0038). The key is
    // `quote-form`; the token key is `form`, the word an author types: {quote form=tweet}.
    options: [
      {
        key: 'quote-form',
        label: 'Quote form',
        preview: 'segmented',
        dictionaryTokens: ['form=auto'],
        values: [
          { token: '', label: 'Automatic', altTokens: ['form=auto'], description: 'The source line decides: a link to X or YouTube, an ISBN or a book reference. Anything else is a plain quote (a web link or a DOI sets Web or Paper when you add it)' },
          { token: 'form=plain', label: 'Plain', description: 'Always the plain quote, whatever the source line holds' },
          { token: 'form=tweet', label: 'Tweet', description: 'Always an X post card' },
          { token: 'form=video', label: 'Video', description: 'Always the video form' },
          { token: 'form=book', label: 'Book', description: 'Always the book form' },
          { token: 'form=paper', label: 'Paper', description: 'Always the paper form' },
          { token: 'form=web', label: 'Web', description: 'Always a web page in a browser window' }
        ]
      }
    ]
  },
  {
    name: 'annotated',
    label: 'Annotated list',
    trigger: '{annotated}',
    aliases: ['sublist=aside'],
    triggerWords: ['annotated'],
    kind: 'modifier',
    resolvesTo: { key: 'sublist', value: 'aside' },
    status: 'stable',
    sample: `### Annotated list
{annotated}

- Registry
  - one source of truth
- Sampler
  - the contract`,
    description: 'List modifier: nested children become right-hand annotations',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'Points that each carry a short note, written as a sub-point.',
    cssModule: 'list'
  },
  {
    name: 'sidebar',
    label: 'Sidebar title',
    trigger: '{sidebar}',
    aliases: ['title=side', 'title=sidebar'],
    triggerWords: ['sidebar'],
    kind: 'modifier',
    resolvesTo: { key: 'title', value: 'side' },
    status: 'stable',
    sample: `### Sidebar title
{sidebar}

- The title sits in a left rail
- Content flows beside it`,
    description: 'Title placement modifier: title in a plain left rail',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'Any text slide whose title should sit in a band on the left.',
    cssModule: 'statement'
  },
  {
    name: 'media',
    authoring: "Write a Markdown image reference ![description](assets/file.png), a video reference or an embed on its own line.",
    label: 'Image',
    trigger: '{media}',
    aliases: [],
    triggerWords: ['media'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Image
{media}

![](assets/sample-image.png)`,
    description: 'A whole image, video or embed fitted below its title, or a full-stage picture with the title on a solid band',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'One image, video or embed that carries the slide on its own.',
    cssModule: 'media',
    options: [{
      key: 'media-title', label: 'Title and picture', preview: 'thumbs', appliesTo: { titlePanel: false },
      values: [
        { token: '', label: 'Title above', description: 'Fit the whole picture below the title' },
        { token: 'media-title=overlay', label: 'Title over picture', description: 'Keep the picture full-stage and put the title on a solid, readable band' }
      ]
    }]
  },
  {
    name: 'contrast',
    authoring: "Write exactly two top-level bullets: the first is the left side and the second is the right side. With no sub-bullets, Manual and Automated are the two sides. Indent sub-bullets under Before and After to supply each column. Do not use headings for the columns. Existing rows in which every bullet contains left / right remain supported; their slash separates the sides.",
    label: 'Contrast',
    trigger: '{contrast}',
    aliases: [],
    triggerWords: ['contrast'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Manual and automated
{contrast}

- Manual
- Automated

### Before and after
{contrast}

- Before
  - Manual work
  - Separate tools
- After
  - Automated work
  - One workspace`,
    description: 'Two-column comparison; opt-in variants: ledger, rows, tint and flip',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'Two sides set against each other, such as before and after.',
    cssModule: 'contrast',
    options: [{
      key: 'variant',
      label: 'Variant',
      preview: 'thumbs',
      values: [
        { token: '', label: 'Default', description: 'Two panels with a vs divider' },
        { token: 'contrast=cards', label: 'Cards', description: 'Legacy alias for the default panels' },
        { token: 'contrast=ledger', label: 'Ledger', description: 'Struck negative, ink positive' },
        { token: 'contrast=rows', label: 'Rows', description: 'Muted → ink typographic arrows' },
        { token: 'contrast=tint', label: 'Tint', description: 'Plain old, tinted-panel new' },
        { token: 'contrast=flip', label: 'Flip', description: 'Carded old-above-new grid' }
      ]
    }]
  },
  {
    name: 'compare',
    authoring: "Use two child groups, each with a label and its body, as shown below. Keep both groups under the comparison heading.",
    label: 'Compare',
    trigger: '{compare}',
    aliases: [],
    triggerWords: ['compare'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### What LLMs can and cannot do
{compare}

#### What LLMs can do for you

Be a **ramp** to higher learning.

#### What LLMs cannot do for you

The learning.`,
    description: '50/50 comparison — two halves (tint vs paper), title hidden, second half reveals',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'Two options of equal weight side by side, with no title.',
    cssModule: 'contrast'
  },
  {
    name: 'copy-visual',
    authoring: "Write one visual reference and a text paragraph, separated by a blank line. The visual and copy share the slide.",
    label: 'Copy + visual',
    trigger: '{copy-visual}',
    aliases: [],
    triggerWords: ['copy-visual'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Copy and visual
{copy-visual}

![](assets/sample-image.png)

Text sits beside a single visual.`,
    description: 'Text and a single visual side by side',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'A short text beside one picture that illustrates it.',
    cssModule: 'media',
    options: LIST_OPTIONS
  },
  {
    name: 'cards',
    authoring: "Write one top-level bullet per card. Use the Cards options to change how the cards appear.",
    label: 'Cards',
    trigger: '{cards}',
    aliases: [],
    triggerWords: ['cards'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Cards
{cards}

- Oracle
- Tool maker
- Tool user

### Cards as label rows {cards=rows}

#### AI as Oracle

- Capabilities: answer questions, summarise
- Chatbots: ChatGPT, Gemini, Claude

#### AI as Tool Maker

- Capabilities: write code, manage a code base
- Tools: Cursor, Lovable, Google AI Studio`,
    description: 'Static grid of equal-weight cards; {cards=grid} pins #### groups to the grid, {cards=rows} lays them as full-width label rows (Label: value lines become label groups)',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'Three to six short points of equal weight.',
    cssModule: 'cards',
    options: [{
      key: 'form',
      label: 'Form',
      preview: 'thumbs',
      values: [
        { token: '', label: 'Adaptive', description: 'Static grid of equal-weight cards' },
        { token: 'cards=grid', label: 'Grid', description: 'Pin heading groups to the grid' },
        { token: 'cards=rows', label: 'Rows', description: 'Lay groups out as full-width label rows' },
        { token: 'cards=stepped', label: 'Stepped', description: 'Step through the cards in sequence' }
      ]
    }, {
      // Ticket 21 ("cards should have option for icons"): the icon on each card resolves through
      // the icon-list pipeline (per-item {icon=lucide:…}, the deck `icons:` map, then the deck
      // vocabulary). `{iconlist}` on a cards slide means the same thing and is accepted as an
      // alias; the compiler answers it with the `cards-iconlist-alias` hint.
      key: 'cards-icons',
      label: 'Icons',
      preview: 'segmented',
      dictionaryTokens: ['iconlist'],
      values: [
        { token: '', label: 'None', description: 'Cards carry their label and body only' },
        { token: 'icons', label: 'Icons', description: 'An accent icon on each card, from {icon=lucide:…} or the deck vocabulary' }
      ]
    }]
  },
  {
    name: 'carousel',
    authoring: "Separate each thought with a blank line. Each block is a carousel item.",
    label: 'Carousel',
    trigger: '{carousel}',
    aliases: [],
    triggerWords: ['carousel'],
    kind: 'container',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Carousel
{carousel}

First thought.

Second thought.`,
    description: 'Step through full sub-slides one at a time',
    category: 'everyday',
    purpose: 'Everyday',
    whenItFits: 'Several full slides stepped through one at a time on one slide.',
    cssModule: 'carousel'
  },

  // -- Structural -------------------------------------------------------------
  {
    name: 'title',
    authoring: "Write the title in the heading and any subtitle as a paragraph below the trigger.",
    label: 'Title',
    trigger: '{title}',
    aliases: [],
    triggerWords: ['title'],
    kind: 'layout',
    titleRegime: 'own',
    status: 'stable',
    sample: `### Understanding agents
{title}

AICC Workshop 2026`,
    description: 'Opening title slide',
    category: 'structural',
    purpose: 'Structure',
    whenItFits: 'The opening slide: talk title, event and author.',
    cssModule: 'title'
  },
  {
    name: 'section',
    authoring: "Write a level-two heading (##), followed by its child slides. An empty parent body becomes a section divider.",
    label: 'Section divider',
    trigger: '{role=section-title}',
    aliases: [],
    triggerWords: [],
    kind: 'layout',
    titleRegime: 'own',
    status: 'stable',
    sample: `## Section divider

### Child slide

- Content makes the parent a section.`,
    description: 'Divider between major parts of the talk',
    category: 'structural',
    purpose: 'Structure',
    whenItFits: 'The start of a major part of the talk.',
    cssModule: 'title'
  },
  {
    name: 'subsection',
    authoring: "Write {sub} under the subsection heading, then its child slides. Leave the divider body empty.",
    label: 'Subsection divider',
    trigger: '{sub}',
    aliases: ['sub'],
    triggerWords: ['sub'],
    kind: 'layout',
    titleRegime: 'own',
    resolvesTo: { key: 'sub', value: true },
    status: 'stable',
    sample: `## Main section

### Subsection divider
{sub}

#### Child slide

- Content makes the parent a subsection.`,
    description: 'Divider under the current section',
    category: 'structural',
    purpose: 'Structure',
    whenItFits: 'The start of a smaller part inside a section.',
    cssModule: 'title'
  },
  {
    name: 'closing',
    authoring: "Write a closing message below the trigger. Separate a link or contact line with a blank line.",
    label: 'Closing',
    trigger: '{closing}',
    aliases: [],
    triggerWords: ['closing'],
    kind: 'layout',
    titleRegime: 'own',
    status: 'stable',
    sample: `### Thank you
{closing}

**Thank you**

yoursite.example`,
    description: 'Closing or thanks slide',
    category: 'structural',
    purpose: 'Structure',
    whenItFits: 'The last slide: thanks, and where to find you and the handout.',
    cssModule: 'title'
  },
  {
    name: 'timeline',
    authoring: "Write one top-level bullet per stop. Put its date or label on the parent and indent the stop details below it.",
    label: 'Timeline',
    trigger: '{timeline}',
    aliases: [],
    triggerWords: ['timeline'],
    bareAliases: [
      { word: 'timelinevertical', key: 'timeline', value: 'vertical' },
      { word: 'timelinehorizontal', key: 'timeline', value: 'horizontal' },
      { word: 'timelinespine', key: 'timeline', value: 'spine' },
      { word: 'timeline-pills', key: 'timeline', value: 'pills' },
      { word: 'timelinepills', key: 'timeline', value: 'pills' },
      { word: 'timelinedynamic', key: 'timeline', value: 'dynamic' }
    ],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Timeline
{timeline}

- 2022
  - Launch
- 2026
  - Agents`,
    description: 'Dated chronology rail',
    category: 'structural',
    purpose: 'Structure',
    whenItFits: 'Events in order, each starting with a year or a date.',
    cssModule: 'timeline',
    options: [{
      key: 'timeline-mode',
      label: 'Timeline mode',
      preview: 'thumbs',
      dictionaryTokens: ['timeline=vertical'],
      values: [
        { token: '', label: 'Auto', description: 'Rail, or columns for large grouped timelines' },
        { token: 'timeline=rail', label: 'Rail', description: 'Vertical dated rail' },
        { token: 'timeline=columns', label: 'Columns', description: 'Grouped columns for tall timelines' },
        { token: 'timeline=compact', label: 'Compact', description: 'Dense single-column rail' },
        { token: 'timeline=horizontal', label: 'Horizontal', description: 'Left-to-right track of dated stops' },
        { token: 'timeline=spine', label: 'Spine', description: 'Central spine, cards alternating above and below' },
        { token: 'timeline=pills', label: 'Pills', description: 'Date pills on the spine, cards below' },
        { token: 'timeline=dynamic', label: 'Dynamic', description: 'Animated build of the timeline' }
      ]
    }]
  },
  {
    name: 'grid',
    authoring: "Write one bullet per tile. Set the grid dimensions with a token such as {blocks:2x2}.",
    label: 'Grid',
    trigger: '{grid}',
    aliases: [],
    triggerWords: ['grid'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Grid
{grid}{blocks:2x2}

- One
- Two
- Three
- Four`,
    description: 'Tiled grid of blocks',
    category: 'structural',
    purpose: 'Structure',
    whenItFits: 'Four to nine short items with no order, laid out as tiles.',
    cssModule: 'cards'
  },
  {
    name: 'system-map',
    authoring: "Write the system as a parent bullet and indent its parts as sub-bullets.",
    label: 'System map',
    trigger: '{system-map}',
    aliases: [],
    triggerWords: ['system-map'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### System map
{system-map}

- TalkWeaver
  - Compiler
  - Editor
  - Runtime`,
    description: 'Central node with satellites and connector rails',
    category: 'structural',
    purpose: 'Structure',
    whenItFits: 'One central thing with the parts that feed into it.',
    cssModule: 'diagrams',
    options: [{
      key: 'palette',
      label: 'Palette',
      preview: 'segmented',
      values: [
        { token: '', label: 'Accent', description: 'Use the accent palette' },
        { token: 'multicolour', label: 'Multicolour', description: 'Use a varied palette for diagram nodes' }
      ]
    }]
  },

  // -- Specialised ------------------------------------------------------------
  {
    name: 'smartart',
    authoring: "Write a bullet hierarchy. Indentation defines the branches of the diagram.",
    label: 'SmartArt',
    trigger: '{smartart}',
    aliases: [],
    triggerWords: ['smartart'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### SmartArt
{smartart}

- Cognition
  - Judgement
- Tools
  - Retrieval`,
    description: 'SmartArt-style node diagram from a nested list',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Groups with sub-points, drawn as boxes joined by lines.',
    cssModule: 'diagrams'
  },
  {
    name: 'timeline-visual',
    authoring: "Write timeline stops as bullets, then a commentary paragraph separated by a blank line.",
    label: 'Timeline + comment',
    trigger: '{timeline-visual}',
    aliases: [],
    triggerWords: ['timeline-visual'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Timeline beside a comment
{timeline-visual}

- 2024: First draft
- 2025: Registry
- 2026: The law

A timeline with a comment lays the two side by side.`,
    description: 'Timeline in one column, comment beside it. Auto-chosen for a timeline paired with a standalone paragraph or quote.',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'A short timeline with a comment beside it.',
    cssModule: 'timeline'
  },
  {
    name: 'list-visual',
    authoring: "Write the feature bullets and a visual reference in separate blocks, with a blank line between them.",
    label: 'List + media',
    trigger: '{list-visual}',
    aliases: [],
    triggerWords: ['list-visual'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Feature list beside media
{list-visual}

- One
- Two
- Three

![](sample.png)`,
    description: 'Feature list in one column, media in the other. Auto-chosen for media plus a list with no prose.',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'A list of features beside one image or video.',
    cssModule: 'list',
    options: LIST_OPTIONS
  },
  {
    name: 'flow',
    authoring: "Write one top-level bullet per node in order. Indent details under the node they belong to.",
    label: 'Flow diagram',
    trigger: '{flow}',
    aliases: [],
    triggerWords: ['flow'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Flow
{flow}

- Outline
- Compile
- Present`,
    description: 'Left-to-right flow diagram from a list',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Steps that lead from one to the next, left to right with arrows.',
    cssModule: 'diagrams',
    options: [{
      key: 'direction',
      label: 'Direction',
      preview: 'segmented',
      values: [
        { token: '', label: 'Horizontal', description: 'Default left-to-right flow' },
        { token: 'flow=horizontal', label: 'Horizontal', description: 'Lay nodes out left to right' },
        { token: 'flow=vertical', label: 'Vertical', description: 'Lay nodes out top to bottom' },
        { token: 'flow=loop', label: 'Loop', description: 'Connect the last node back to the first' },
        { token: 'flow=branch', label: 'Branch', description: 'Show a branching flow' }
      ]
    }]
  },
  {
    name: 'image-claim',
    authoring: "Write an image reference on its own line, then the claims as bullets after a blank line.",
    label: 'Image + claim',
    trigger: '{image-claim}',
    aliases: [],
    triggerWords: ['image-claim'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Image and claim
{image-claim}

![](assets/sample-image.png)

- The visual carries the moment
- Claims annotate it`,
    description: 'Image with a callout list of claims beside it',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'An image with two or three claims about it beside it.',
    cssModule: 'media'
  },
  {
    name: 'cta-screenshots',
    authoring: "Write the screenshot image reference, then the caption and an action token such as [Action: Get started -> https://example.com].",
    label: 'CTA + screenshots',
    trigger: '{cta-screenshots}',
    aliases: [],
    triggerWords: ['cta-screenshots'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### CTA screenshots
{cta-screenshots}

![](assets/sample-image.png)

- Try it today
- [Action: Get started -> https://example.com]`,
    description: 'Screenshot strip beside callouts and action items',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Screenshots beside what to do next and the link to do it.',
    cssModule: 'media'
  },
  {
    name: 'trace',
    authoring: "Write speaker-labelled turns as bullets, using a colon between each speaker and message.",
    label: 'Trace (transcript)',
    trigger: '{trace}',
    aliases: [],
    triggerWords: ['trace'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Trace
{trace}

- User: What is a layout?
- Agent: A named slide geometry.`,
    description: 'Role-tagged transcript of a turn-taking exchange',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'A conversation with an AI, turn by turn, as a transcript.',
    cssModule: 'trace'
  },
  {
    name: 'trace-dialogue',
    authoring: "Write one speaker-labelled turn per line, with a colon between the speaker and message.",
    label: 'Trace (any dialogue)',
    trigger: '{trace}',
    aliases: [],
    triggerWords: [],
    kind: 'layout',
    titleRegime: 'top',
    resolvesTo: { key: 'layout', value: 'trace' },
    status: 'stable',
    sample: `### trace-dialogue
{trace}

Speaker: Plain dialogue works too.
Listener: It is still a trace.`,
    description: 'Any speaker-labelled dialogue rendered as a trace',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Any conversation between named speakers, line by line.',
    cssModule: 'trace'
  },
  {
    name: 'chat',
    authoring: "Enclose the conversation in a fenced chat block: three backticks followed by chat, then the turns, then three closing backticks. Supported labels are user:, bot:, model-reasoning:, context-retrieval:, tool-call: and tool-results:. A reasoning label may include a duration such as (4s). \n\nMessage bodies render literal text: Markdown emphasis, links and bullets inside a message are not formatted. AI chat shows hidden work as disclosure rows; choose AI chat with behind the scenes to put that work in a separate panel.\n\nIn the Inspector, open Layout for History sidebar, Text size, Reveal, Streaming and Disclosures.",
    label: 'AI chat',
    trigger: '{chat}',
    aliases: [],
    triggerWords: ['chat'],
    kind: 'layout',
    titleRegime: 'hidden',
    status: 'stable',
    sample: `### Refund policy
{chat}

\`\`\`chat
user: What changed in our refund policy last month?
model-reasoning (4s): They want last month’s changes.
context-retrieval:
  Refund Policy v4.2
tool-call: search_policy_docs {"topic": "refunds"}
tool-results:
  Refund window cut from 30 to 14 days
bot: The refund window shrank from 30 to 14 days.
\`\`\``,
    description: 'A chat window; reasoning, sources and tool calls are rows you click open',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'An AI conversation with the hidden work shown as rows between question and answer.',
    cssModule: 'simulation',
    options: [SIM_VERSION_GROUP, SIM_SIDEBAR_GROUP, SIM_OPEN_GROUP, SIM_REVEAL_GROUP, SIM_STREAM_GROUP, SIM_SIZE_GROUP]
  },
  {
    name: 'chat-lanes',
    authoring: "Use a fenced chat block with user:, bot:, model-reasoning:, context-retrieval:, tool-call: and tool-results: labels. Indent continuation lines under their turn. Close the block with three backticks. \n\nMessage bodies render literal text rather than inline Markdown. This layout places hidden work beside the conversation; AI chat shows it as disclosure rows.\n\nIn the Inspector, open Layout for History sidebar, Text size, Reveal, Streaming and Disclosures.",
    label: 'AI chat with behind the scenes',
    trigger: '{chat-lanes}',
    aliases: [],
    triggerWords: ['chat-lanes'],
    kind: 'layout',
    titleRegime: 'hidden',
    status: 'stable',
    sample: `### Refund policy
{chat-lanes}

\`\`\`chat
user: What changed in our refund policy last month?
model-reasoning (4s): They want last month’s changes.
tool-call: search_policy_docs {"topic": "refunds"}
tool-results:
  Refund window cut from 30 to 14 days
bot: The refund window shrank from 30 to 14 days.
\`\`\``,
    description: 'A chat window beside a Behind the scenes panel of reasoning, context and tool cards',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'An AI conversation where the audience should see the work beside the answer.',
    cssModule: 'simulation',
    options: [SIM_SIDEBAR_GROUP, SIM_OPEN_GROUP, SIM_REVEAL_GROUP, SIM_STREAM_GROUP, SIM_SIZE_GROUP]
  },
  {
    name: 'terminal',
    authoring: "Enclose shell text in a fenced terminal block and close it with three backticks. Start commands with $; following lines are their output.",
    label: 'Terminal',
    trigger: '{terminal}',
    aliases: [],
    triggerWords: ['terminal'],
    kind: 'layout',
    titleRegime: 'hidden',
    status: 'stable',
    sample: `### A shell session
{terminal}

\`\`\`terminal
~/policy $ ls
change-log.md  refund-policy.md
$ git log --oneline -1
a41c9e2 Cut refund window to 14 days
\`\`\``,
    description: 'A plain shell window with typed commands and their output',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Commands and their output, as they would look in a terminal.',
    cssModule: 'simulation',
    options: [SIM_REVEAL_GROUP, SIM_SIZE_GROUP]
  },
  {
    name: 'terminal-agent',
    authoring: "Enclose labelled turns in a fenced terminal block. Use user:, bot:, model-reasoning:, context-retrieval:, tool-call: and tool-results:. Close the block with three backticks.",
    label: 'Agent in a terminal',
    trigger: '{terminal-agent}',
    aliases: [],
    triggerWords: ['terminal-agent'],
    kind: 'layout',
    titleRegime: 'hidden',
    status: 'stable',
    sample: `### An agent at work
{terminal-agent}

\`\`\`terminal
user: What changed in our refund policy last month?
model-reasoning (4s): check the change log first
tool-call: search_policy_docs {"topic": "refunds"}
tool-results:
  Refund window cut from 30 to 14 days
  Digital goods: refundable only if unused
bot: The refund window shrank from 30 to 14 days.
\`\`\``,
    description: 'A coding-agent command line: prompt, thinking, tool calls and an answer',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'An AI agent doing work in a terminal, one tool block at a time.',
    cssModule: 'simulation',
    options: [SIM_OPEN_GROUP, SIM_REVEAL_GROUP, SIM_SIZE_GROUP]
  },
  {
    name: 'code',
    label: 'Code',
    trigger: '{code}',
    aliases: [],
    triggerWords: ['code'],
    kind: 'component',
    titleRegime: 'top',
    resolvesTo: { key: 'layout', value: 'code' },
    status: 'stable',
    sample: `### Code
{code}

\`\`\`python
def greet():
    return "hello"
\`\`\``,
    description: 'Build-time syntax-highlighted code panel',
    category: 'specialised',
    purpose: 'Specialised',
    pickerEligible: false,
    cssModule: 'trace'
  },
  {
    name: 'table',
    authoring: "Write each column as a parent bullet and its cells as indented sub-bullets, in row order. A Markdown pipe table is also supported.",
    label: 'Table',
    trigger: '{table}',
    aliases: [],
    triggerWords: ['table'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    object: {
      storage: 'trigger-list',
      widget: 'table',
      editor: 'grid',
      // Duplicated with insert-objects.ts because this registry must stay import-free for compiler
      // parity harnesses; scripts/test-object-blocks.mjs:38-41 pins byte equality.
      emptySkeleton: () =>
        '|  |  |  |\n| :--- | :--- | :--- |\n|  |  |  |\n|  |  |  |\n|  |  |  |'
    },
    sample: `### Table
{table}

- Role
  - Oracle
  - Tool user
- Where
  - ChatGPT
  - Codex`,
    description: 'Nested list rendered as a table',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Items that share the same attributes, compared in rows and columns.',
    cssModule: 'table',
    options: [
      ...GLOBAL_OPTION_GROUPS.filter((group) => group.key === 'media-placement'),
      {
        key: 'headers',
        label: 'Headers',
        preview: 'segmented',
        values: [
          { token: '', label: 'Default' },
          ...([
            ['row', 'Top row'],
            ['column', 'First column'],
            ['both', 'Both'],
            ['none', 'None'],
          ] as const).map(([mode, label]) => ({ token: `headers=${mode}`, label }))
        ]
      },
      {
        key: 'empty',
        label: 'Empty cells',
        preview: 'segmented',
        values: [
          { token: '', label: 'Dash' },
          { token: 'empty=blank', label: 'Blank' }
        ]
      },
      // Ticket 21 (Dominik, 2026-09-13: "table should have option whether columns and header rows
      // are displayed"). Two orthogonal groups, so both can be switched on one slide; one shared
      // `table=` key would make the second token a trigger-conflict.
      {
        key: 'table-header',
        label: 'Header row',
        preview: 'segmented',
        dictionaryTokens: ['table-header=on'],
        values: [
          { token: '', label: 'Header', description: 'The first row is a tinted, bold header row' },
          { token: 'table-header=off', label: 'Plain', description: 'The first row is an ordinary row: no tint, no weight' }
        ]
      },
      {
        key: 'table-columns',
        label: 'Column rules',
        preview: 'segmented',
        dictionaryTokens: ['table-columns=on'],
        values: [
          { token: '', label: 'Grid', description: 'Hairline rules between columns and rows' },
          { token: 'table-columns=off', label: 'Rows only', description: 'Hairline rules between rows only; no column dividers' }
        ]
      },
      // 0.41 preview 2 (Dominik: "table should have an option not to have first column emphasised").
      // A third orthogonal group in the same `table-<part>=off` style as the two above.
      {
        key: 'table-first-column',
        label: 'First column',
        preview: 'segmented',
        dictionaryTokens: ['table-first-column=on'],
        values: [
          { token: '', label: 'Accent', description: 'The first column is set in the accent colour' },
          { token: 'table-first-column=off', label: 'Plain', description: 'The first column reads like the other columns: ink, no accent' }
        ]
      },
      {
        key: 'table-bands',
        label: 'Row bands',
        preview: 'segmented',
        values: [
          { token: '', label: 'Default', description: 'Use the table’s normal row treatment' },
          { token: 'table-bands=on', label: 'Row bands', description: 'Give each body row its own band' }
        ]
      }
    ]
  },
  {
    name: 'qr',
    label: 'QR code',
    trigger: '[QR: https://example.com | Label]',
    aliases: [],
    triggerWords: [],
    kind: 'component',
    status: 'stable',
    sample: `### QR code

[QR: https://example.com | Label]`,
    description: 'Build-time QR code element',
    category: 'specialised',
    purpose: 'Specialised',
    pickerEligible: false,
    cssModule: 'media'
  },
  {
    name: 'action',
    label: 'Action button',
    trigger: '[Action: Label -> https://example.com]',
    aliases: [],
    triggerWords: [],
    kind: 'component',
    status: 'stable',
    sample: `### Action button

[Action: Label -> https://example.com]`,
    description: 'Accent action button element',
    category: 'specialised',
    purpose: 'Specialised',
    pickerEligible: false
  },
  {
    name: 'embed',
    label: 'Embed / simulation',
    trigger: '[Embed: https://example.com]',
    aliases: [],
    triggerWords: [],
    kind: 'component',
    status: 'stable',
    sample: `### Embed

[Embed: https://example.com]`,
    description: 'Embedded iframe or live simulation element',
    category: 'specialised',
    purpose: 'Specialised',
    pickerEligible: false
  },
  {
    name: 'auto-embed',
    label: 'Auto-embed (bare URL)',
    trigger: 'https://example.com',
    aliases: [],
    triggerWords: [],
    kind: 'component',
    status: 'stable',
    sample: `### Auto-embed

https://example.com`,
    description: 'A bare URL on its own line auto-embeds',
    category: 'specialised',
    purpose: 'Specialised',
    pickerEligible: false
  },
  {
    name: 'logolist',
    label: 'Logo list',
    trigger: '{logolist}',
    aliases: ['logos', 'liststyle=logos'],
    triggerWords: ['logolist','logos'],
    kind: 'modifier',
    resolvesTo: { key: 'liststyle', value: 'logos' },
    status: 'stable',
    sample: `### Logo list
{logolist}

- OpenAI
- Anthropic
- Google`,
    description: 'List styling flag: brand logos only',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Products or companies, shown by their logos.'
  },
  {
    name: 'image-quote',
    authoring: "Write an image reference, a quotation starting with >, and an attribution bullet as separate blocks.",
    label: 'Image + quote',
    trigger: '{image-quote}',
    aliases: ['imagequote'],
    triggerWords: ['image-quote','imagequote'],
    kind: 'layout',
    titleRegime: 'hidden',
    status: 'stable',
    sample: `### Image quote
{image-quote}

![](assets/sample-image.png)

> Practical tools for daily use.

- Source`,
    description: 'Quote beside an image with an accent attribution bar',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'A quotation beside a picture of the person or the source.',
    cssModule: 'media'
  },
  {
    name: 'image-grid',
    authoring: "Write each image as a Markdown image reference in its own block, separated by a blank line.",
    label: 'Image grid',
    trigger: '{image-grid}',
    aliases: ['imagegrid'],
    triggerWords: ['image-grid','imagegrid'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Image grid
{image-grid}

![First](assets/sample-image.png)

![Second](assets/sample-image.png)`,
    description: 'Figure cells with a caption under each',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Several images, each with a caption beneath it.',
    cssModule: 'media'
  },
  {
    name: 'chart',
    authoring: "Write one bullet per value as label: number. Choose the chart type in the layout options.",
    label: 'Chart',
    trigger: '{chart}',
    aliases: [],
    triggerWords: ['chart'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    object: {
      storage: 'fence',
      compatStorage: ['trigger-list'],
      widget: 'chart',
      editor: 'outline',
      emptySkeleton: () => '- Alpha: 40\n- Beta: 25\n- Gamma: 35'
    },
    sample: `### Chart
{chart}

- Alpha: 40
- Beta: 25
- Gamma: 35`,
    description: 'Generic chart container; bar chart by default',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Values to compare; a bar chart unless you choose another kind.',
    cssModule: 'charts',
    options: [{
      key: 'values',
      label: 'Values',
      preview: 'segmented',
      values: [
        { token: '', label: 'Shown' },
        { token: 'novalues', label: 'Hidden', description: 'Hide chart value labels; keep relative shape' }
      ]
    }, {
      key: 'chart-shape',
      label: 'Chart shape',
      preview: 'thumbs',
      values: [
        { token: '', label: 'Auto', description: 'Shape inferred from the data lines' },
        { token: 'chart=bar', label: 'Bars' },
        { token: 'chart=pie', label: 'Pie' },
        { token: 'chart=line', label: 'Line' }
      ]
    }]
  },
  {
    name: 'barchart',
    authoring: "Write one bullet per bar as label: number.",
    label: 'Bar chart',
    trigger: '{barchart}',
    aliases: [],
    triggerWords: ['barchart'],
    kind: 'layout',
    titleRegime: 'top',
    resolvesTo: { key: 'chart', value: 'bar' },
    status: 'stable',
    object: {
      storage: 'fence',
      compatStorage: ['trigger-list'],
      widget: 'chart',
      editor: 'outline',
      emptySkeleton: () => '- Alpha: 40\n- Beta: 25\n- Gamma: 35'
    },
    sample: `### Bar chart
{barchart}

- Alpha: 40
- Beta: 25
- Gamma: 35`,
    description: 'Bar chart from a value list',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'A few values compared by size, written as label: number.',
    cssModule: 'charts'
  },
  {
    name: 'piechart',
    authoring: "Write one bullet per slice as label: number.",
    label: 'Pie chart',
    trigger: '{piechart}',
    aliases: [],
    triggerWords: ['piechart'],
    kind: 'layout',
    titleRegime: 'top',
    resolvesTo: { key: 'chart', value: 'pie' },
    status: 'stable',
    object: {
      storage: 'fence',
      compatStorage: ['trigger-list'],
      widget: 'chart',
      editor: 'outline',
      emptySkeleton: () => '- Alpha: 40\n- Beta: 25\n- Gamma: 35'
    },
    sample: `### Pie chart
{piechart}

- Alpha: 40
- Beta: 25
- Gamma: 35`,
    description: 'Pie chart from a value list',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Shares of a whole that add up to a hundred.',
    cssModule: 'charts'
  },
  {
    name: 'linechart',
    authoring: "Write the points in order as bullets containing label: number.",
    label: 'Line chart',
    trigger: '{linechart}',
    aliases: ['curve'],
    triggerWords: ['linechart','curve'],
    kind: 'layout',
    titleRegime: 'top',
    resolvesTo: { key: 'chart', value: 'line' },
    status: 'stable',
    object: {
      storage: 'fence',
      compatStorage: ['trigger-list'],
      widget: 'chart',
      editor: 'outline',
      emptySkeleton: () => '- 2022: 1\n- 2024: 50\n- 2026: 100'
    },
    sample: `### Line chart
{linechart}

- 2022: 1
- 2024: 50
- 2026: 100`,
    description: 'Line chart from a value list',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Values that change over time.',
    cssModule: 'charts'
  },
  {
    name: 'sigmoid',
    authoring: "Write the stages as bullets containing label: number.",
    label: 'S-curve (sigmoid)',
    trigger: '{sigmoid}',
    aliases: [],
    triggerWords: ['sigmoid'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### S-curve
{sigmoid}

- Early: 10
- Growth: 50
- Mature: 90`,
    description: 'Conceptual S-curve from staged items',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'Growth that starts slowly, speeds up and then levels off.',
    cssModule: 'charts'
  },
  {
    name: 'timetable',
    authoring: "Write one bullet per entry with its time, a hyphen and its description.",
    label: 'Timetable',
    trigger: '{timetable}',
    aliases: [],
    triggerWords: ['timetable'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Timetable
{timetable}

- 09:00 - Welcome
- 10:30 - Break
- 11:00 - Workshop`,
    description: 'Day schedule rows with distinct break styling',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'A day\'s schedule, with times and breaks.',
    cssModule: 'table'
  },
  {
    name: 'table-outline',
    authoring: "Write each column heading as a parent bullet, then indent its cells in row order.",
    label: 'Table from outline',
    trigger: '{table}',
    aliases: [],
    triggerWords: [],
    kind: 'layout',
    titleRegime: 'top',
    resolvesTo: { key: 'layout', value: 'table' },
    status: 'stable',
    sample: `### table-outline
{table}

- Column A
  - One
  - Two
- Column B
  - Three
  - Four`,
    description: 'Depth-0 list items become column headers',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'A table where each top-level point becomes a column.',
    cssModule: 'table'
  },
  {
    name: 'plainlist',
    label: 'Plain list',
    trigger: '{plainlist}',
    aliases: ['liststyle=plain'],
    triggerWords: ['plainlist'],
    kind: 'modifier',
    resolvesTo: { key: 'liststyle', value: 'plain' },
    status: 'stable',
    sample: `### plainlist
{plainlist}

- Plain item
- Another plain item`,
    description: 'List styling flag: force a plain list',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'A list that should stay plain when the deck adds icons elsewhere.',
    cssModule: 'media'
  },
  {
    name: 'stmt-list',
    authoring: "Write the claim as a paragraph, then the points as bullets after a blank line.",
    label: 'Statement + list',
    trigger: '{stmt-list}',
    aliases: ['stmtlist'],
    triggerWords: ['stmt-list','stmtlist'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### stmt-list
{stmt-list}

The claim sits beside the list.

- First point
- Second point`,
    description: 'Statement column beside a list column',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'One claim beside the points that support it.',
    cssModule: 'statement'
  },
  {
    name: 'links',
    authoring: "Write Markdown links as [label](https://example.com), with separate links in separate blocks.",
    label: 'Links index',
    trigger: '{links}',
    aliases: [],
    triggerWords: ['links'],
    kind: 'layout',
    titleRegime: 'sidebar',
    status: 'stable',
    sample: `### links
{links}

[Example](https://example.com)`,
    description: 'Manual links index slide',
    category: 'specialised',
    purpose: 'Specialised',
    whenItFits: 'A slide of links for people to follow up afterwards.',
    cssModule: 'list'
  },

  // -- Diagrams ---------------------------------------------------------------
  {
    name: 'columns',
    authoring: "Use child groups beneath the slide heading, one group per column, as shown in the example.",
    label: 'Columns',
    trigger: '{columns}',
    aliases: [],
    triggerWords: ['columns'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Columns
{columns}

#### Left

- One
- Two

#### Right

- Three
- Four`,
    description: 'Top-level nodes in equal columns',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'Two to four groups, each a #### heading with its own points.',
    cssModule: 'columns'
  },
  {
    name: '2col',
    label: 'Two columns',
    trigger: '{2col}',
    aliases: [],
    triggerWords: ['2col'],
    kind: 'modifier',
    resolvesTo: { key: 'cols', value: '2' },
    status: 'stable',
    sample: `### 2col
{2col}

#### Left

- One

#### Right

- Two`,
    description: 'Column arity flag: two equal columns',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'A long list split into two equal columns.',
    cssModule: 'statement'
  },
  {
    name: '3col',
    label: 'Three columns',
    trigger: '{3col}',
    aliases: [],
    triggerWords: ['3col'],
    kind: 'modifier',
    resolvesTo: { key: 'cols', value: '3' },
    status: 'stable',
    sample: `### 3col
{3col}

#### One

- A

#### Two

- B

#### Three

- C`,
    description: 'Column arity flag: three equal columns',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'A long list of short items split into three columns.'
  },
  {
    name: 'pyramid',
    authoring: "Write the tiers as top-level bullets, from apex to base. Indent details under the relevant tier.",
    label: 'Pyramid',
    trigger: '{pyramid}',
    aliases: [],
    triggerWords: ['pyramid'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Pyramid
{pyramid}

- Apex
- Middle
- Base`,
    description: 'Stacked tiers: narrow apex, widest base',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'Levels that build on each other, with the foundation last.',
    cssModule: 'diagrams'
  },
  {
    name: 'orgchart',
    authoring: "Write the lead as a parent bullet and indent its reports beneath it. Further indentation creates deeper levels.",
    label: 'Org chart',
    trigger: '{orgchart}',
    aliases: [],
    triggerWords: ['orgchart'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Org chart
{orgchart}

- Lead
  - Team A
  - Team B`,
    description: 'Top node with a child tree from a nested list',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'A hierarchy: one item at the top with sub-points beneath it.',
    cssModule: 'diagrams'
  },
  {
    name: 'mindmap',
    authoring: "Write the central topic as a parent bullet and indent its branches beneath it.",
    label: 'Mind map',
    trigger: '{mindmap}',
    aliases: [],
    triggerWords: ['mindmap'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    object: {
      storage: 'trigger-list',
      widget: 'mindmap',
      editor: 'outline',
      // Duplicated with insert-objects.ts because this registry must stay import-free for compiler
      // parity harnesses; scripts/test-object-blocks.mjs:38-41 pins byte equality.
      emptySkeleton: () => '- Central idea\n  - First branch\n  - Second branch'
    },
    sample: `### Mind map
{mindmap}

- AI as oracle
  - Capabilities
  - Chatbots`,
    description: 'Central node with children radiating as branches',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'One idea with branches and sub-branches around it.',
    cssModule: 'diagrams'
  },
  {
    name: 'mermaid',
    label: 'Mermaid diagram',
    trigger: '```mermaid',
    aliases: [],
    triggerWords: ['mermaid'],
    kind: 'component',
    status: 'unverified',
    object: {
      storage: 'fence',
      widget: 'mermaid',
      editor: 'source',
      // Duplicated with insert-objects.ts because this registry must stay import-free for compiler
      // parity harnesses; scripts/test-object-blocks.mjs:38-41 pins byte equality.
      emptySkeleton: () => '```mermaid\nflowchart LR\n  A[Start] --> B[Next]\n```'
    },
    sample: `### Mermaid diagram

\`\`\`mermaid
flowchart LR
  A[Draft] --> B[Feedback]
\`\`\``,
    description: 'Fenced mermaid diagram, rendered client-side (vendored, strict security)',
    category: 'diagrams',
    purpose: 'Diagrams',
    pickerEligible: false,
    cssModule: 'diagrams'
  },
  {
    name: 'svg',
    label: 'SVG illustration',
    trigger: '```svg',
    aliases: [],
    triggerWords: ['svg'],
    kind: 'component',
    status: 'unverified',
    object: {
      storage: 'fence',
      widget: 'svg',
      editor: 'source',
      // Duplicated with insert-objects.ts because this registry must stay import-free for compiler
      // parity harnesses; scripts/test-object-blocks.mjs:38-41 pins byte equality.
      emptySkeleton: () =>
        '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">\n  <rect width="320" height="180" rx="12" fill="#f2f0ea"/>\n</svg>\n```'
    },
    sample: `### SVG illustration

\`\`\`svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">
  <rect width="320" height="180" rx="12" fill="#f2f0ea"/>
</svg>
\`\`\``,
    description: 'Fenced inline SVG, sanitised fail-closed at build time',
    category: 'diagrams',
    purpose: 'Diagrams',
    pickerEligible: false,
    cssModule: 'diagrams'
  },
  {
    name: 'conceptmap',
    authoring: "Write one relationship per bullet as source -relationship- target.",
    label: 'Concept map',
    trigger: '{conceptmap}',
    aliases: [],
    triggerWords: ['conceptmap'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Concept map
{conceptmap}

- Model -powers- Agent
- Agent -uses- Tools`,
    description: 'Node-edge graph from relation lines',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'Things joined by named links, written as A -> B: label.',
    cssModule: 'diagrams'
  },
  {
    name: 'stats',
    authoring: "Write one bullet per statistic as value: description.",
    label: 'Stats',
    trigger: '{stats}',
    aliases: [],
    triggerWords: ['stats'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Stats
{stats}

- 1 billion: weekly users
- 5 days: to one million users`,
    description: 'Big-number row',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'Two to four big numbers, each written as number: what it counts.',
    cssModule: 'stats'
  },
  {
    name: 'process',
    authoring: "Write one top-level bullet per stage, in process order.",
    label: 'Process / agenda strip',
    trigger: '{process}',
    aliases: ['agenda'],
    triggerWords: ['process','agenda'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Process strip
{process}

- Discover
- Design
- Build`,
    description: 'Numbered-circle agenda strip on a connector line',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'Three to six steps in order, shown as a strip of numbered stops.',
    cssModule: 'diagrams'
  },
  {
    name: 'steps',
    authoring: "Write one top-level bullet per step, in order.",
    label: 'Steps',
    trigger: '{steps}',
    aliases: ['stairs'],
    triggerWords: ['steps','stairs'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Steps
{steps}

- Crawl
- Walk
- Run`,
    description: 'Ascending staircase',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'Stages that rise, each one a step up from the last.',
    cssModule: 'diagrams'
  },
  {
    name: 'iconrow',
    authoring: "Write one top-level bullet per item. Add {icon=lucide:name} to choose its icon; indent supporting text beneath the item.",
    label: 'Icon row',
    trigger: '{iconrow}',
    aliases: ['icon-row'],
    triggerWords: ['iconrow','icon-row'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Icon row
{iconrow}

- Model {icon=lucide:brain}
  - outputs tokens
- Orchestration {icon=lucide:computer}
  - runs them`,
    description: 'Horizontal icon, label and description row',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'Three to five items in a row, each with an icon and a short note.',
    cssModule: 'icon-row'
  },
  {
    name: 'cycle',
    authoring: "Write one top-level bullet per stage, in cycle order.",
    label: 'Cycle',
    trigger: '{cycle}',
    aliases: [],
    triggerWords: ['cycle'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Cycle
{cycle}

- Repetition
- Reflection`,
    description: 'Circular arrow flow',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'Stages that repeat, the last leading back to the first.',
    cssModule: 'cycle'
  },
  {
    name: 'equation',
    authoring: "Write one top-level bullet per term. The trigger chooses the equation treatment.",
    label: 'Equation',
    trigger: '{equation=pills}',
    aliases: ['equation=circle', 'equation=square', 'equation=oval'],
    triggerWords: ['equation'],
    kind: 'layout',
    titleRegime: 'top',
    status: 'stable',
    sample: `### Equation
{equation=pills}

- Time
- Effort
- Learning`,
    description: 'Converging relationship: items combine into a result',
    category: 'diagrams',
    purpose: 'Diagrams',
    whenItFits: 'Parts that combine into a result, with the result last.',
    cssModule: 'equation',
    options: [{
      key: 'shape',
      label: 'Term shape',
      preview: 'thumbs',
      values: [
        { token: '', label: 'Pills', description: 'Use the default pill-shaped terms' },
        { token: 'equation=pills', label: 'Pills', description: 'Use pill-shaped terms' },
        { token: 'equation=circle', label: 'Circle', description: 'Use circular terms' },
        { token: 'equation=square', label: 'Square', description: 'Use square terms' },
        { token: 'equation=oval', label: 'Oval', description: 'Use oval terms' }
      ]
    }]
  },

  // -- Modes and modifiers ----------------------------------------------------
  {
    name: 'reveal',
    label: 'Reveal mode',
    trigger: '{reveal}',
    aliases: ['mode=reveal'],
    triggerWords: ['reveal'],
    kind: 'modifier',
    resolvesTo: { key: 'mode', value: 'reveal' },
    status: 'stable',
    sample: `### Reveal mode
{reveal}

- Beat one
- Beat two
- Beat three`,
    description: 'Step mode: reveal content one beat at a time',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'Points you want to show one at a time as you speak.',
    cssModule: 'diagrams'
  },
  {
    name: 'group',
    label: 'Group reveal',
    trigger: '{group}',
    aliases: [],
    triggerWords: ['group'],
    kind: 'modifier',
    resolvesTo: { key: 'revealgroup', value: true },
    status: 'stable',
    sample: `### Group reveal
{group}{reveal}

- These arrive
- as one beat`,
    description: 'Reveal a list as one beat instead of one bullet',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A list that should appear all at once on a revealed slide.'
  },
  {
    name: 'focus',
    label: 'Focus mode',
    trigger: '{focus}',
    aliases: ['mode=focus'],
    triggerWords: ['focus'],
    kind: 'modifier',
    resolvesTo: { key: 'mode', value: 'focus' },
    status: 'stable',
    sample: `### Focus mode
{focus}

- Focus this
- Then this
- Then this`,
    description: 'Step mode: focus each beat, dimming the rest',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'Points you talk through in turn, the others dimmed but visible.'
  },
  {
    name: 'trigger-line',
    label: 'Trigger line',
    trigger: '{contrast}',
    aliases: [],
    triggerWords: [],
    kind: 'modifier',
    resolvesTo: { key: 'layout', value: 'contrast' },
    status: 'stable',
    sample: `### trigger-line
{contrast}

- Heading stays clean
- Trigger sits on its own line`,
    description: 'Put a trigger on the line under a heading',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'Two sides set against each other; gives the same slide as Contrast.'
  },
  {
    name: 'countdown',
    label: 'Countdown',
    trigger: '{countdown-digits-90s}',
    aliases: ['countdown-bar-3min'],
    triggerWords: [],
    kind: 'component',
    dynamicPatterns: [{
      source: '^countdown-(digits|bar)-(.+)$',
      resolution: [
        { key: 'countdown', value: '$2' },
        { key: 'countdown-style', value: '$1' }
      ]
    }],
    status: 'stable',
    sample: `### Countdown element
{countdown-digits-90s}

Discuss with your neighbour.`,
    description: 'Per-slide countdown element',
    category: 'modes',
    purpose: 'Modes',
    pickerEligible: false,
    cssModule: 'stats'
  },
  {
    name: 'notitle',
    label: 'No title',
    trigger: '{notitle}',
    aliases: ['title=off', 'title=none', 'title=hide'],
    triggerWords: ['notitle'],
    kind: 'modifier',
    status: 'stable',
    sample: `### notitle
{notitle}

The visible heading is suppressed.`,
    description: 'Hide the on-slide title while keeping navigation text',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A slide that speaks for itself; the title stays for navigation only.',
    cssModule: 'stats'
  },
  {
    name: 'titletop',
    label: 'Title top',
    trigger: '{titletop}',
    aliases: ['title=top'],
    triggerWords: ['titletop'],
    kind: 'modifier',
    status: 'stable',
    sample: `### titletop
{titletop}

- Force the title rail to the top
- Keep the layout otherwise intact`,
    description: 'Force the top-title treatment',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A slide whose title should run across the top, not in a side band.'
  },
  {
    name: 'accent',
    label: 'Section accent',
    trigger: '{accent=vermilion}',
    aliases: [],
    triggerWords: [],
    kind: 'modifier',
    sectionOnly: true,
    status: 'stable',
    sample: `## accent — pinned section colour
{accent=vermilion}

### Every child keeps the pin

- Named colour, never a hex value`,
    description: 'Pin this section to a named colour from the deck palette',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A section that should keep one colour from the deck palette.',
    options: [{
      key: 'accent',
      label: 'Section accent',
      preview: 'segmented',
      values: [
        { token: '', label: 'Cycle', description: 'Use the deterministic section-index cycle' },
        { token: 'accent=cobalt', label: 'Cobalt', swatch: '#0f4bd8' },
        { token: 'accent=emerald', label: 'Emerald', swatch: '#0a7a5c' },
        { token: 'accent=vermilion', label: 'Vermilion', swatch: '#c2410c' },
        { token: 'accent=forest', label: 'Forest', description: 'Available in the green palette', swatch: '#166534' }
      ]
    }]
  },
  {
    // 0.44 look: a section's lead colour, over the talk's rotation (compiler/scripts/lib/section-leads.mjs).
    name: 'section-colour',
    label: 'Section colour',
    trigger: '{section-colour=amber}',
    aliases: [],
    triggerWords: [],
    kind: 'modifier',
    sectionOnly: true,
    status: 'stable',
    sample: `## section-colour — this section in amber
{section-colour=amber}

### Every slide of the section takes it

- The divider, the statements, the side rail and the title tab`,
    description: 'Give this section one of the five lead colours of the Ocean look, whatever the rotation gives it',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A section that should keep one lead colour; the other sections keep theirs.',
    // Not a layout to pick (the layout picker is locked by ADR-0032 §4): set in the talk's metadata or on the ## line.
    pickerEligible: false,
    options: [{
      key: 'section-colour',
      label: 'Section colour',
      preview: 'segmented',
      values: sectionColourChoices()
    }]
  },
  {
    name: 'nostep',
    label: 'No stepping',
    trigger: '{nostep}',
    aliases: [],
    triggerWords: ['nostep'],
    kind: 'modifier',
    status: 'stable',
    sample: `### nostep
{nostep}{reveal}

- Everything stays visible
- Even when reveal mode is active`,
    description: 'Disable stepping on this slide',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A slide that should show everything at once in a stepped section.'
  },
  {
    // 0.38 ticket 03 (ADR-0034): Next walks the slide's still images in the zoomed view.
    // {no-image-steps} is the same key switched off, for a talk that has the setting on.
    // Not a layout to pick: it is offered in the Inspector's Steps options and in the talk's
    // settings, so the layout picker (locked by ADR-0032 §4) is unchanged.
    name: 'image-steps',
    label: 'Step through images',
    trigger: '{image-steps}',
    aliases: [],
    triggerWords: ['image-steps'],
    bareAliases: [{ word: 'no-image-steps', key: 'image-steps', value: 'off' }],
    kind: 'modifier',
    status: 'stable',
    sample: `### Step through images
{image-steps}

![First](assets/sample-image.png)
![Second](assets/sample-image.png)`,
    description: 'Next shows each image enlarged in turn, then the whole slide again',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A slide of several images you want to talk through one at a time.',
    pickerEligible: false
  },
  {
    // 0.38 ticket 02: every piece of bold, underline, strikethrough and highlight in the slide
    // body starts as plain text and gains its emphasis on a press of Next. Italic and the title
    // are not steps. Not a layout to pick: it is offered in the Inspector's Steps options, so the
    // layout picker (locked by ADR-0032 §4) is unchanged.
    name: 'emphasis-steps',
    label: 'Emphasis appears on Next',
    trigger: '{emphasis-steps}',
    aliases: [],
    triggerWords: ['emphasis-steps'],
    kind: 'modifier',
    status: 'stable',
    sample: `### Emphasis appears on Next
{emphasis-steps}

- The first point has a **key phrase**
- The second has a ==highlighted claim==
- The third is ++underlined++, and one word is ~~struck~~`,
    description: 'Bold, underline, strikethrough and highlight each appear on a press of Next, in reading order',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A slide where you want to draw the eye to one phrase at a time as you speak.',
    pickerEligible: false
  },
  {
    // ADR-0032 amendment point 5 (ticket 08): the talk's "Before the Run" section. Its slides
    // are the pre-work form's steps, answered on the handout link before the day; presenting leaves
    // them out. Only on a `##` section.
    name: 'prework',
    label: 'Pre-work section',
    trigger: '{prework}',
    aliases: [],
    triggerWords: ['prework'],
    kind: 'modifier',
    sectionOnly: true,
    status: 'stable',
    sample: `## Before the Run
{prework}

Three short steps before Monday.

### Read this first

- One idea per slide`,
    description: 'Section: the pre-work form participants answer before the Run; its slides are the steps and are not presented',
    category: 'modes',
    purpose: 'Modes',
    pickerEligible: false
  },
  {
    // Ticket 08: a pre-task step — its list is the instructions; participants mark it done ({readonly} opts out).
    name: 'task',
    label: 'Pre-task',
    trigger: '{task}',
    aliases: [],
    triggerWords: ['task'],
    kind: 'modifier',
    status: 'stable',
    sample: `## Before the Run
{prework}

### Task 1: draft one real email
{task}

- Pick an email you need to send this week
- Ask Copilot to draft it`,
    description: 'Pre-work step: a task participants do before the Run and mark as done (its list is the instructions)',
    category: 'modes',
    purpose: 'Modes',
    pickerEligible: false
  },
  {
    // Ticket 08 fix round: with {task}, participants only read the task — no Mark as done.
    name: 'readonly',
    label: 'Read-only task',
    trigger: '{readonly}',
    aliases: [],
    triggerWords: ['readonly'],
    kind: 'modifier',
    status: 'stable',
    sample: `## Before the Run
{prework}

### Task 2: bring one file
{task}{readonly}

- Choose a document with no personal data in it`,
    description: 'Pre-task: participants read it; there is nothing to mark as done',
    category: 'modes',
    purpose: 'Modes',
    pickerEligible: false
  },
  {
    // Ticket 08: a quick knowledge check — a single-choice poll whose right option carries {right}.
    name: 'check',
    label: 'Quick check',
    trigger: '{check}',
    aliases: [],
    triggerWords: ['check'],
    kind: 'modifier',
    status: 'stable',
    sample: `## Before the Run
{prework}

### Quick check: what makes something an agent?
{poll=single}{check}

- It answers in full sentences
- It uses tools to carry out steps for you {right}
- Not sure yet`,
    description: 'Pre-work step: a single-choice quick check; the right option ends with {right}; participants get no marks',
    category: 'modes',
    purpose: 'Modes',
    pickerEligible: false
  },
  {
    // Ticket 08: written at the END OF A LIST ITEM of a quick check (not on the trigger line): the
    // right option. Only the presenter sees it; the compiler strips it from every audience surface.
    name: 'right',
    label: 'Right answer',
    trigger: '{right}',
    aliases: [],
    triggerWords: ['right'],
    kind: 'modifier',
    status: 'stable',
    sample: `## Before the Run
{prework}

### Quick check: which one acts?
{poll=single}{check}

- A chat
- An agent {right}`,
    description: 'Quick check list item: marks the right option (only you see it)',
    category: 'modes',
    purpose: 'Modes',
    pickerEligible: false
  },
  {
    // Ticket 08: any pre-work step — participants cannot ask about it ("Questions about it: Off").
    name: 'noask',
    label: 'No questions about this step',
    trigger: '{noask}',
    aliases: [],
    triggerWords: ['noask'],
    kind: 'modifier',
    status: 'stable',
    sample: `## Before the Run
{prework}

### Welcome
{noask}

- Read two short slides`,
    description: 'Pre-work step: participants cannot ask about this step',
    category: 'modes',
    purpose: 'Modes',
    pickerEligible: false
  },
  {
    // 2026-10-19 prework-responses design: a task, quick check or question whose answer stays on the
    // participant's phone ("Local only"); nothing about the step is sent.
    name: 'local',
    label: 'Local only',
    trigger: '{local}',
    aliases: [],
    triggerWords: ['local'],
    kind: 'modifier',
    status: 'stable',
    sample: `### Try one prompt on a paper of your own
{task}{minutes=20}{local}

1. Pick a paper you know well`,
    description: 'Work-file step: the answer stays on the participant\'s phone and is never sent',
    category: 'modes',
    purpose: 'Modes',
    pickerEligible: false
  },
  {
    // ADR-0032 §2 (ticket 01): {names} on a board slide lets participants add an optional name to
    // their cards. The Inspector's Board section writes it (board-names group); bare on purpose.
    name: 'names',
    label: 'Names on board cards',
    trigger: '{names}',
    aliases: [],
    triggerWords: ['names'],
    kind: 'modifier',
    status: 'stable',
    sample: `### What should we keep, change, try?
{poll=board}{names}

- Keep
- Change
- Try`,
    description: 'Board slides: participants may add an optional name to a card (only the presenter sees it)',
    category: 'modes',
    purpose: 'Modes',
    pickerEligible: false
  },
  {
    name: 'novalues',
    label: 'No values',
    trigger: '{novalues}',
    aliases: ['nonumbers'],
    triggerWords: ['novalues','nonumbers'],
    kind: 'modifier',
    status: 'stable',
    sample: `### novalues — shape-only comparison
{barchart}{novalues}

- Organising your life: 15
- Finding resources: 20
- Learning subject: 40`,
    description: 'Hide chart value labels — bars keep only their relative shape',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A chart where the shape matters and the exact numbers do not.'
  },
  {
    name: 'sidebar-40',
    label: 'Sidebar width',
    trigger: '{sidebar-40}',
    aliases: ['{sidebar-30}', '{sidebar-35}', '{sidebar-50}'],
    triggerWords: [],
    kind: 'modifier',
    dynamicPatterns: [{
      source: '^sidebar-(30|35|40|50)$',
      resolution: [
        { key: 'title', value: 'side' },
        { key: 'split', value: '$1' }
      ]
    }],
    status: 'stable',
    sample: `### sidebar-40 — pinned rail width
{sidebar-40}

- Wide rail shortens the text measure
- 30 and 35 and 50 are the other stops`,
    description: 'Pin the title-sidebar rail width (30/35/40/50%)',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A title band wider or narrower than the layout gives by default.'
  },
  {
    name: 'page-70',
    label: 'Page width',
    // An Inspector option token (Page width group), not a layout to pick.
    pickerEligible: false,
    trigger: '{page-80}',
    aliases: ['{page-60}', '{page-70}'],
    triggerWords: [],
    kind: 'modifier',
    dynamicPatterns: [{
      source: '^page-(60|70|80)$',
      resolution: [
        { key: 'embedsplit', value: '$1' }
      ]
    }],
    status: 'stable',
    sample: `### page-80 — wide embedded page
{page-80}

- Text beside the page stays short

[Embed: page.html]`,
    description: 'Pin the share of the slide width an embedded page takes beside text (60/70/80%)',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A slide with a live page and a few words, where the page needs more or less room.'
  },
  {
    name: 'font-body',
    label: 'Font size',
    trigger: '{font-body=l}',
    aliases: ['{font-title=xl}'],
    triggerWords: [],
    kind: 'modifier',
    status: 'stable',
    sample: `### font-body — per-slide type override
{font-body=l}{font-title=s}

- Body steps up one size
- The title steps down one`,
    description: 'Per-slide body/title size: xs s m l xl',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A slide whose text should be a size larger or smaller than the rest.'
  },
  {
    name: 'grid-linear',
    authoring: "Put the container trigger under a level-two section heading. Its child slides supply the grid items.",
    label: 'Grid linear',
    trigger: '{grid-linear}',
    aliases: [],
    triggerWords: ['grid-linear'],
    kind: 'container',
    sectionOnly: true,
    status: 'stable',
    sample: `## grid-linear
{grid-linear}

### First child

- One

### Second child

- Two`,
    description: 'Section container mode: grid, stepped in order',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A section shown as a grid of its slides, then each in order.'
  },
  {
    name: 'grid-zoom',
    authoring: "Put the container trigger under a level-two section heading. Its child slides supply the zoomable grid items.",
    label: 'Grid zoom',
    trigger: '{grid-zoom}',
    aliases: [],
    triggerWords: ['grid-zoom'],
    kind: 'container',
    sectionOnly: true,
    status: 'stable',
    sample: `## grid-zoom
{grid-zoom}

### First child

- One

### Second child

- Two`,
    description: 'Section container mode: grid, zoom into each child',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A section shown as a grid of its slides, zooming into each one.'
  },
  {
    name: 'contents',
    authoring: "Put {contents} under the section heading. Its child headings supply the contents entries.",
    label: 'Contents',
    trigger: '{contents}',
    aliases: [],
    triggerWords: ['contents'],
    kind: 'container',
    sectionOnly: true,
    status: 'stable',
    sample: `## contents
{contents}

### First child

- One

### Second child

- Two

## contents strip {contents=strip}

### Third child

- Three

### Fourth child

- Four`,
    description: 'Section container mode: agenda rail; {contents=strip} = filmstrip footer variant (ADR-0007)',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A section that opens with a list of what is in it.',
    options: [{
      key: 'variant',
      label: 'Variant',
      preview: 'segmented',
      values: [
        { token: '', label: 'Rail', description: 'Thin agenda rail' },
        { token: 'contents=strip', label: 'Strip', description: 'Filmstrip footer of child miniatures' }
      ]
    }]
  },
  {
    name: 'timer-audience',
    authoring: "Put {timer=10min}{timer-audience} under the section heading and the timed slides beneath it.",
    label: 'Timer audience',
    trigger: '{timer-audience}',
    aliases: [],
    triggerWords: ['timer-audience'],
    kind: 'container',
    resolvesTo: { key: 'timer-show', value: 'audience' },
    sectionOnly: true,
    status: 'unverified',
    sample: `## timer-audience
{timer=10min}{timer-audience}

### Timed child

- The section timer is visible to the room.`,
    description: 'Show a section timer to the audience',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A timed section where the audience sees the clock too.'
  },
  {
    name: 'multicolour',
    label: 'Multicolour nodes',
    trigger: '{multicolour}',
    aliases: ['multicolor'],
    triggerWords: ['multicolour','multicolor'],
    kind: 'modifier',
    status: 'stable',
    sample: `### multicolour
{system-map}{multicolour}{centre=TalkWeaver}

- Compiler
- Editor
- Runtime
- Presenter`,
    description: 'Opt-in varied palette for supported diagram nodes',
    category: 'modes',
    purpose: 'Modes',
    whenItFits: 'A diagram whose boxes should each have their own colour.'
  }
]

export type ObjectLayoutDef = LayoutDef & { object: ObjectDeclaration }

export interface ObjectInsertEntry {
  name: string
  menuLabel: string
  commandLabel: string
  commandId: `insert-object-${string}`
  action: `insert-${string}`
  route: 'object' | 'layout-picker'
  keywords: string[]
}

export function objectLayoutEntries(
  layouts: readonly LayoutDef[] = LAYOUTS
): ObjectLayoutDef[] {
  return layouts.filter((entry): entry is ObjectLayoutDef => entry.object !== undefined)
}

export function objectLayoutEntryForBlockKind(
  kind: string,
  layouts: readonly LayoutDef[] = LAYOUTS
): ObjectLayoutDef | undefined {
  // GFM and trigger-list tables share the table declaration while retaining their byte-distinct
  // internal block kinds.
  const entryName = kind === 'gfm-table' || kind === 'trigger-table' ? 'table' : kind
  return objectLayoutEntries(layouts).find((entry) => entry.name === entryName)
}

export function isFencedObjectLayout(
  entry: LayoutDef | undefined
): entry is ObjectLayoutDef {
  return entry?.object?.storage === 'fence'
}

export function objectLayoutReadsStorage(
  entry: LayoutDef | undefined,
  storage: ObjectStorage
): entry is ObjectLayoutDef {
  return Boolean(
    entry?.object
    && (
      entry.object.storage === storage
      || entry.object.compatStorage?.includes(storage)
    )
  )
}

const INSERT_PRESENTATION: Record<string, {
  menuLabel?: string
  commandLabel?: string
  keywords?: string[]
}> = {
  table: {
    menuLabel: 'Table',
    commandLabel: 'Insert table',
    keywords: ['insert', 'table', 'object', 'grid']
  },
  mindmap: {
    menuLabel: 'Mindmap',
    commandLabel: 'Insert mindmap',
    keywords: ['insert', 'mindmap', 'object', 'markmap']
  },
  mermaid: {
    menuLabel: 'Mermaid',
    commandLabel: 'Insert Mermaid diagram',
    keywords: ['insert', 'mermaid', 'diagram', 'object', 'flowchart', 'sequence']
  },
  svg: {
    menuLabel: 'SVG',
    commandLabel: 'Insert SVG',
    keywords: ['insert', 'svg', 'object', 'vector']
  }
}

const LAYOUT_FAMILY_INSERTS: ObjectInsertEntry[] = [
  {
    name: 'chart',
    menuLabel: 'Chart',
    commandLabel: 'Insert chart',
    commandId: 'insert-object-chart',
    action: 'insert-chart',
    route: 'layout-picker',
    keywords: ['insert', 'chart', 'object', 'bar', 'pie', 'line']
  },
  {
    name: 'diagram',
    menuLabel: 'Diagram',
    commandLabel: 'Insert diagram…',
    commandId: 'insert-object-diagram',
    action: 'insert-diagram',
    route: 'layout-picker',
    keywords: ['insert', 'diagram', 'object', 'pyramid', 'orgchart', 'concept', 'cycle', 'flow']
  }
]

function insertAfter(
  entries: ObjectInsertEntry[],
  anchor: string,
  inserted: ObjectInsertEntry,
  fallbackIndex: number
): void {
  const anchorIndex = entries.findIndex((entry) => entry.name === anchor)
  entries.splice(anchorIndex >= 0 ? anchorIndex + 1 : fallbackIndex, 0, inserted)
}

/**
 * A component-kind entry with no `object` declaration (code, QR, action button, embed, auto-embed,
 * countdown): it is inserted at the cursor from the Insert menu and the action bar, never chosen in
 * the layout picker (ADR-0032 §4). Object components (mermaid, svg) keep their own doors above.
 */
export interface ComponentInsertEntry {
  name: string
  menuLabel: string
  commandLabel: string
  commandId: `insert-component-${string}`
  /** The source written at the cursor, as its own blank-line-separated block (empty for a planner entry). */
  snippet: string
  keywords: string[]
  /**
   * Written by a planner instead of a snippet. `notes`: speaker notes for the slide at the caret, through
   * the notes planner, which the compiler's reading must confirm keeps them private (notes-planner.ts).
   */
  planner?: 'notes'
}

/** Speaker notes in the Insert registry (ADR-0042): not a layout, written by the notes planner, never as a snippet. */
const NOTES_INSERT_ENTRY: ComponentInsertEntry = {
  name: 'notes',
  menuLabel: 'Speaker notes',
  commandLabel: 'Insert speaker notes',
  commandId: 'insert-component-notes',
  snippet: '',
  keywords: ['insert', 'speaker notes', 'notes', 'presenter', 'private', 'script'],
  planner: 'notes'
}

const COMPONENT_INSERT_PRESENTATION: Record<string, {
  menuLabel: string
  commandLabel?: string
  snippet?: string
  keywords?: string[]
}> = {
  code: { menuLabel: 'Code', snippet: '```python\n\n```', keywords: ['insert', 'code', 'snippet', 'syntax', 'fence'] },
  qr: { menuLabel: 'QR code', keywords: ['insert', 'qr', 'code', 'link', 'audience'] },
  action: { menuLabel: 'Action button', keywords: ['insert', 'action', 'button', 'link', 'call to action'] },
  embed: { menuLabel: 'Embed', commandLabel: 'Insert embed / simulation', keywords: ['insert', 'embed', 'simulation', 'iframe', 'website', 'video'] },
  'auto-embed': { menuLabel: 'Auto-embed', commandLabel: 'Insert auto-embed (bare URL)', keywords: ['insert', 'embed', 'url', 'video', 'website', 'bare'] },
  countdown: { menuLabel: 'Countdown', commandLabel: 'Insert countdown', keywords: ['insert', 'countdown', 'timer', 'clock', 'activity'] }
}

export function componentInsertEntries(
  layouts: readonly LayoutDef[] = LAYOUTS
): ComponentInsertEntry[] {
  return [...componentLayoutEntries(layouts), NOTES_INSERT_ENTRY]
}

function componentLayoutEntries(layouts: readonly LayoutDef[]): ComponentInsertEntry[] {
  return layouts
    .filter((entry) => entry.kind === 'component' && entry.object === undefined)
    .map((entry): ComponentInsertEntry => {
      const presentation = COMPONENT_INSERT_PRESENTATION[entry.name]
      const menuLabel = presentation?.menuLabel ?? entry.label
      return {
        name: entry.name,
        menuLabel,
        commandLabel: presentation?.commandLabel ?? `Insert ${menuLabel}`,
        commandId: `insert-component-${entry.name}`,
        snippet: presentation?.snippet ?? entry.trigger,
        keywords: presentation?.keywords ?? ['insert', entry.name, 'component']
      }
    })
}

export function objectInsertEntries(
  layouts: readonly LayoutDef[] = LAYOUTS
): ObjectInsertEntry[] {
  const objectEntries = objectLayoutEntries(layouts)
  const declaredNames = new Set(objectEntries.map((entry) => entry.name))
  // A resolved alias such as barchart declares its own detection/rendering behaviour, but its
  // resolvesTo key points at the one family entry that owns the insert door.
  const entries = objectEntries
    .filter((entry) => !(
      entry.resolvesTo
      && declaredNames.has(entry.resolvesTo.key)
    ))
    .map((entry): ObjectInsertEntry => {
    const presentation = INSERT_PRESENTATION[entry.name]
    const menuLabel = presentation?.menuLabel
      ?? `${entry.name.slice(0, 1).toUpperCase()}${entry.name.slice(1)}`
    return {
      name: entry.name,
      menuLabel,
      commandLabel: presentation?.commandLabel ?? `Insert ${menuLabel}`,
      commandId: `insert-object-${entry.name}`,
      action: `insert-${entry.name}`,
      route: 'object',
      keywords: presentation?.keywords ?? ['insert', entry.name, 'object', entry.object.editor]
    }
  })
  const chart = entries.find((entry) => entry.name === 'chart')
  if (chart) {
    entries.splice(entries.indexOf(chart), 1)
    insertAfter(entries, 'mindmap', chart, Math.min(2, entries.length))
  } else {
    insertAfter(entries, 'mindmap', LAYOUT_FAMILY_INSERTS[0], Math.min(2, entries.length))
  }
  const svgIndex = entries.findIndex((entry) => entry.name === 'svg')
  if (!entries.some((entry) => entry.name === LAYOUT_FAMILY_INSERTS[1].name)) {
    insertAfter(
      entries,
      'mermaid',
      LAYOUT_FAMILY_INSERTS[1],
      svgIndex >= 0 ? svgIndex : entries.length
    )
  }
  return entries
}
