import { VIDEO_MARKER_RE } from "./video-markers.mjs";
import { OPEN_PATTERN_TOKENS, VALUE_TRIGGER_DICTIONARY, resolveTrigger, resolveDynamicTrigger } from "../triggers.mjs";
import { renderInline } from "./00-inline-render.mjs";
import { parseVideoEmbed, isVideoEmbedUrl } from "./image-line-rules.mjs";
export { parseVideoEmbed, isVideoEmbedUrl };
import { LIST_VALUE_KEYS, TRIGGER_LINE_RE, tokenizeTriggerBody } from "./trigger-tokenizer.mjs";
import { TITLE_REGIME_BY_LAYOUT } from "./trigger-dictionary.generated.mjs";
import { normaliseTriggerValue } from "./trigger-value-spelling.mjs";

export { renderInline };
// Tokenise the inside of a `{…}` attribute trailer into tokens separated by whitespace OR a
// comma, EXCEPT that a double-quoted value may contain spaces and commas: `kicker="A, B"` is one
// token. A quoted value runs from the opening `"` to the next `"`; there is NO nested-quote
// support — a `"` always closes the value (escaped quotes inside a value are not supported; keep
// values quote-free). Bare flags (`sub`) and unquoted `key=value` tokens tokenise as before.
//
// Comma is a separator so concatenated triggers `{numbered,reveal}` split exactly like the
// space form `{numbered reveal}` (ADR-0004 concatenation; both merge into one attrs set).
// =============================================================================
// 2. Trigger & heading-attribute parsing, layout decisions — curly attrs, Trigger Dictionary application, layout inference
// =============================================================================

// Keys whose VALUE is a comma-separated LIST (ADR-0037 `tags=intro,team`). For these — and only
// these — a comma after the `=` is part of the value, not a token separator, so the unquoted ADR
// storage form tokenises as one token. Every other comma keeps its ADR-0004 concatenation meaning
// (`{numbered,reveal}` still splits). Mirrored by 12-outline-edit.mjs rawTriggerTokens — keep in sync.
export { LIST_VALUE_KEYS };

// Keys that legitimately accept a value WITHOUT being a Trigger Dictionary bare word — these are
// parameterised attributes always written as `key=value` (or, for `sub`, as a bare flag handled
// by the dictionary). A bare token that is NOT in the dictionary and NOT one of these is an
// unknown trigger → `unknown-trigger:<word>` warning (never a silent ignore; ADR-0004).
// `title=show` is the one bare-ish exception kept as an explicit key=value (no bare alias).
//
// parseHeadingAttrs (ADR-0004 resolver):
//   - Collects ALL trailing `{…}` brace groups so adjacent braces concatenate:
//       `### T {numbered}{reveal}` ≡ `{numbered reveal}` ≡ `{numbered,reveal}`.
//   - Each token is either explicit `key=value` (kept verbatim), or a BARE word resolved through
//     the Trigger Dictionary to its (key,value). An unknown bare word → `unknown-trigger:<word>`.
//   - If two tokens set the SAME key to DIFFERENT values, LAST WINS and a
//     `trigger-conflict:<key>:<old>→<new>` warning is emitted.
// Returns { title, attrs, warnings } — warnings is always an array (possibly empty); callers
// fold it into the build warnings list.
// ADR-0020 R1 (2026-07-25): explicit key=value / key:value tokens must resolve through the
// registry — a registered value vocabulary, or a registry-declared open pattern. Dictionary-
// resolved bare words are exempt: their (key,value) pairs ARE registry data.
const OPEN_PATTERN_BY_KEY = new Map(OPEN_PATTERN_TOKENS.map((token) => [token.key, token]));
function validateExplicitToken(key, value, form, warnings) {
  const vocab = VALUE_TRIGGER_DICTIONARY[key];
  if (form === "equals" && Array.isArray(vocab) && vocab.includes(String(value))) return;
  const open = OPEN_PATTERN_BY_KEY.get(key);
  if (open && open.form === form && new RegExp(`^(?:${open.pattern})$`).test(String(value))) return;
  warnings.push(`unresolved-trigger:${key}=${value}`);
}

// The trailing `{…}` groups of a heading, as parseHeadingAttrs peels them (right to left, each
// group from the first `{` after the previous `}`), with their positions in `raw` and whether each
// is AUTHORED: reached from whitespace (or the start of `raw`), directly or through the groups
// written right before it (`Title {a}{b}`). A group written straight after a text character
// (`https://example.org/{icon=x}`, an escaped `\{icon=x}`) is not authored. parseHeadingAttrs
// itself peels every group, as it always has; the icon on a title (plain view ticket 07) and the
// outline verbs that write it read only authored groups, so text that merely ends in braces
// never becomes, or is edited as, an icon. Returns [{ start, end, inner, authored }] in line order;
// `end` is the index after the group's `}`.
export function headingBraceGroups(raw) {
  const s = String(raw ?? "");
  let end = s.trimEnd().length;
  const groups = [];
  while (end > 0 && s[end - 1] === "}") {
    const prevClose = end >= 2 ? s.lastIndexOf("}", end - 2) : -1;
    const start = s.indexOf("{", prevClose + 1);
    if (start < 0 || start >= end) break; // no `{` of its own: a stray `}` is text
    groups.unshift({ start, end, inner: s.slice(start + 1, end - 1), authored: false });
    end = start;
    while (end > 0 && /\s/.test(s[end - 1])) end -= 1;
  }
  groups.forEach((group, index) => {
    const spaced = group.start === 0 || /\s/.test(s[group.start - 1]);
    const joined = index > 0 && groups[index - 1].end === group.start;
    group.authored = spaced || (joined && groups[index - 1].authored);
  });
  return groups;
}

// The `icon=VALUE` tokens of one group body, as the tokeniser reads them ({ raw, source, start, end }).
export function iconTokensInGroup(inner) {
  return tokenizeTriggerBody(inner).filter((token) => token.raw.startsWith("icon="));
}

// A heading's own icon (plain view ticket 07): { key, groups }. `groups` are the authored groups
// that hold an `icon=` token ({ start, end } in `raw`), in line order; `key` is the value of the
// LAST such token as written (quotes unwrapped by the tokeniser), or null when there is none or it
// is empty. This is the one reading of "the icon on this heading": the outline tree takes a title's
// icon from it (14-outline-tree.mjs), and the Plain editor's reader (src/shared/
// plain-view-icon-tokens.ts) must return the same for every line (test:plain-view-icon-token-parity).
export function headingIconGroups(raw) {
  const groups = [];
  let key = null;
  for (const group of headingBraceGroups(raw)) {
    if (!group.authored) continue;
    const tokens = iconTokensInGroup(group.inner);
    if (!tokens.length) continue;
    groups.push({ start: group.start, end: group.end });
    key = tokens[tokens.length - 1].raw.slice(5).trim() || null;
  }
  return { key, groups };
}

// Whether the icon a heading's attrs carry was written in an authored group. null: the heading
// has no `icon=` token. The LAST icon token decides, as the last one sets attrs.icon.
export function headingIconIsAuthored(rawTitle) {
  const withIcon = headingBraceGroups(rawTitle).filter((group) => iconTokensInGroup(group.inner).length > 0);
  return withIcon.length ? withIcon[withIcon.length - 1].authored : null;
}

export function parseHeadingAttrs(rawTitle) {
  // Peel trailing `{…}` groups off the end of the heading, right-to-left, so any number of
  // adjacent or whitespace-separated brace groups concatenate. Stop at the first non-brace
  // trailing content (that is the real title). A group may be empty (`{}` → no tokens).
  let title = rawTitle.trimEnd();
  const groups = [];
  for (;;) {
    const m = title.match(/^([\s\S]*?)\s*\{([^}]*)\}$/);
    if (!m) break;
    groups.unshift(m[2]);
    title = m[1].trimEnd();
  }
  const attrs = {};
  const warnings = [];
  // Whether the id set so far came from a group that is ONLY `{id=…}` — the form the shared slide-id
  // resolver (slide-id.mjs) reads.
  let idFromIdGroup = false;
  let groupIsIdOnly = false;
  const setKey = (key, value) => {
    // last-wins on conflicting layout/mode/etc.; warn only on a real value change. Not for two
    // `{id=…}` groups: which of them a slide keeps is the resolver's call, and the author hears it
    // once, as its `duplicate-slide-id-merged` warning — never also as a conflict naming the other.
    // An id inside a many-token group is invisible to the resolver, so that conflict is still told.
    const resolverSeesBoth = key === "id" && idFromIdGroup && groupIsIdOnly;
    if (!resolverSeesBoth && Object.prototype.hasOwnProperty.call(attrs, key) && attrs[key] !== value) {
      warnings.push(`trigger-conflict:${key}:${attrs[key]}→${value}`);
    }
    attrs[key] = value;
    if (key === "id") idFromIdGroup = groupIsIdOnly;
  };
  for (const group of groups) {
    groupIsIdOnly = /^\s*id=[A-Za-z0-9_-]+\s*$/.test(group);
    for (const { raw: tok } of tokenizeTriggerBody(group)) {
      if (!tok) continue;
      const eq = tok.indexOf("=");
      if (eq > 0) {
        // Explicit `key=value` (a double-quoted value is already unwrapped by the tokeniser, so a
        // value may contain spaces). Kept verbatim — explicit form is unchanged by the resolver.
        const key = tok.slice(0, eq);
        const value = normaliseTriggerValue(key, tok.slice(eq + 1));
        // Visibility is independent of placement, even across separate Trigger lines.
        setKey(key === "title" && (value === "show" || value === "compact") ? "titleDisplay" : key, value);
        validateExplicitToken(key, value, "equals", warnings);
        continue;
      }
      // Colon form `key:value` — currently the `{blocks:RxC}` grid-dimension trigger (e.g.
      // `{blocks:3x3}`, `{blocks:2x5}`). Parsed like `key=value` so a grid/tiles slide can pin its
      // rows×cols. Only fires when the part before `:` is a legal key word, so prose colons in a
      // (rare) heading token do not get mistaken for an attribute.
      const colon = tok.indexOf(":");
      if (colon > 0 && /^[\w-]+$/.test(tok.slice(0, colon))) {
        const key = tok.slice(0, colon);
        const value = tok.slice(colon + 1);
        setKey(key, value);
        validateExplicitToken(key, value, "colon", warnings);
        continue;
      }
      // A legal bare token is an identifier-like word. It may LEAD with a digit (e.g. the
      // `2col`/`3col` column shortcuts) — those are valid dictionary words — so allow a leading
      // digit but still require it to be alphanumeric/`-`/`_` throughout (no punctuation soup).
      if (!/^[\w-]+$/.test(tok)) continue; // not a legal bare token
      // BARE word: resolve through the Trigger Dictionary (container-mode flags {grid-linear},
      // {grid-zoom}, {contents} live there too, mirroring {carousel}).
      const resolved = resolveTrigger(tok);
      if (resolved) {
        setKey(resolved.key, resolved.value);
        continue;
      }
      // Dynamic trigger families (parameterised bare words, e.g. {countdown-digits-30s}) —
      // resolved by the dictionary file's family regexes, so ADR-0004's "the dictionary is
      // the resolver" still holds for generated words.
      const dynamic = resolveDynamicTrigger(tok);
      if (dynamic) {
        for (const pair of dynamic) setKey(pair.key, pair.value);
      } else {
        // Unknown bare word: never a silent ignore (ADR-0004). Still record the flag so an
        // unrecognised marker is not lost downstream, but surface a warning so the dictionary
        // stays load-bearing.
        warnings.push(`unknown-trigger:${tok}`);
        attrs[tok] = true;
      }
    }
  }
  return { title: title.trim(), attrs, warnings };
}

// ADR-0015 — Trigger line. A body line consisting ONLY of `{…}` groups (whitespace-separated)
// is slide-level attributes, not content. 2026-07-08: this holds ANYWHERE in a slide's body,
// not just as the first non-blank line after the heading — cloning/moving slides can strand a
// Trigger line mid-body, and `{…}` must never render as slide text. (Fenced code lines are
// exempt — the caller's fence guard keeps them verbatim.)
// Same vocabulary as heading Triggers; parseTriggerLine returns { attrs, warnings } or null.
export function parseTriggerLine(line) {
  const t = String(line ?? "").trim();
  if (!t || !TRIGGER_LINE_RE.test(t)) return null;
  const parsed = parseHeadingAttrs(t);
  return { attrs: parsed.attrs, warnings: parsed.warnings };
}

// Resolve a slide's authored stepping mode from its heading attrs.
//   {mode=reveal} | {mode=focus}  → that mode activates on arrival;
//   {reveal=steps}                → alias for {mode=reveal} (legacy; kept for the timeline).
// Returns "reveal" | "focus" | "" (none). An unrecognised mode value is ignored.
export function resolveAuthoredMode(attrs = {}) {
  const m = attrs.mode;
  if (m === "reveal" || m === "focus") return m;
  if (attrs.reveal === "steps") return "reveal";
  return "";
}

// Countdown duration → whole seconds (layout batch 2, 2026-06-12). Accepted: `30s`, bare
// seconds (`90`), `3min`/`3m`, `m:ss` (`1:30`). Anything else → null (the compiler warns
// `countdown-unparsed:<value>` and drops the element — never silent, never NaN in markup).
export function parseCountdownDuration(value) {
  const t = String(value ?? "").trim().toLowerCase();
  if (!t) return null;
  let m = t.match(/^(\d+)\s*s(ec(onds?)?)?$/);
  if (m) return Number(m[1]);
  m = t.match(/^(\d+)\s*m(in(utes?)?)?$/);
  if (m) return Number(m[1]) * 60;
  m = t.match(/^(\d+):([0-5]\d)$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = t.match(/^(\d+)$/);
  if (m) return Number(m[1]);
  return null;
}

// Section accent rotation — keys every accent-driven CSS device off var(--accent), and now the
// matching per-section TINT off var(--tint) (ADR-0005 skin, 2026-07-10). Each cycle entry is
// `{ accent, tint }`: the accent drives kickers/highlights/diagram fills/progress tick, the tint
// drives title-sidebar panels and boxed backgrounds — a persistent "you are here" signal.
// DEFAULT cycle (ADR-0005): cobalt → emerald → vermilion, then repeat.
export const SECTION_ACCENTS = [
  { name: "cobalt", accent: "#0f4bd8", tint: "#e8eefc" },
  { name: "emerald", accent: "#0a7a5c", tint: "#e4f3ee" },
  { name: "vermilion", accent: "#c2410c", tint: "#fcece3" },
];

// Green alternate palette ({palette:green}, deck-level): main green leads, with cohesive
// supporting hues. Each carries its own tint so the sidebar/panel treatment stays legible.
export const SECTION_ACCENTS_GREEN = [
  { name: "forest", accent: "#166534", tint: "#e4f3ee" },
  { name: "vermilion", accent: "#c2410c", tint: "#fcece3" },
  { name: "cobalt", accent: "#0f4bd8", tint: "#e8eefc" },
  { name: "emerald", accent: "#15803d", tint: "#e6f4ec" },
];

// Slide-background choices are palette TINTS, never saturated accents. They are deliberately
// stable across deck palettes because `{bg=name}` is an explicit visual choice on one slide.
export const SLIDE_BACKGROUND_TINTS = new Map([
  ["cobalt", "#e8eefc"],
  ["emerald", "#e4f3ee"],
  ["vermilion", "#fcece3"],
  ["forest", "#e4f3ee"],
]);

export function backgroundTintForName(name) {
  return SLIDE_BACKGROUND_TINTS.get(String(name ?? "").trim().toLowerCase()) || null;
}

// === The 0.44 look ("ocean", docs/design/2026-11-10-native-slide-redesign) =========================
// Locked by Dominik (round verdicts 5 to 8): Ocean #1273C4 is the main colour, Deeper Ocean #0D5A9E the
// second strength (white icon and label on it), amber #FF9F1C the bold companion, light neutral and white
// grounds, near-black #16181D for text and thin lines only. A deck with no `palette:` gets this look;
// `palette: bold` is the same look with amber leading the statement and divider slides (not the title slide);
// `palette: classic` restores the pre-0.44 look (cobalt → emerald → vermilion and the old slide styling);
// `palette: green` keeps its own pre-0.44 green cycle and the classic styling, as before.
//
// Internally the model's palette is one of "ocean" | "ocean-bold" | "" (classic) | "green", so every
// function below that took "" for the classic cycle still does.
export const OCEAN_MAIN = "#1273C4";
export const OCEAN_DEEP = "#0D5A9E";
export const OCEAN_LIGHT = "#E8F1FC";
export const OCEAN_COMPANION = "#FF9F1C";

// Forest and Slate (docs/design/2026-11-23-forest-slate-palettes): the Ocean look in another main colour. The slide
// structure, the amber companion, the neutrals and the five section leads are Ocean's; only the three strengths of the
// main colour differ (and the pie strengths and Slate's key-word colour, in skin/zz-x-ocean-80-palettes.css).
export const LOOK_PALETTES = {
  forest: { name: "forest", accent: "#0F766E", tint: "#E4F3F0", deep: "#0A5650" },
  slate: { name: "slate", accent: "#334155", tint: "#EBEFF5", deep: "#1E293B" },
};
const LOOK_PALETTE_LIST = Object.values(LOOK_PALETTES);

/** The second strength of any main colour: 22% of the way to black (Ocean gives #0E5A99, pinned to the
 *  locked #0D5A9E). Deep enough to carry white type wherever the main colour does. */
export function deepStrengthOf(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) return OCEAN_DEEP;
  if (m[1].toLowerCase() === OCEAN_MAIN.slice(1).toLowerCase()) return OCEAN_DEEP;
  const pinned = LOOK_PALETTE_LIST.find((entry) => entry.accent.slice(1).toLowerCase() === m[1].toLowerCase());
  if (pinned) return pinned.deep;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c * 0.78));
  return `#${ch.map((c) => c.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

/** The light strength of any main colour: 9% of it over white (Ocean gives #E8F1FC, the locked light). */
export function lightStrengthOf(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) return OCEAN_LIGHT;
  if (m[1].toLowerCase() === OCEAN_MAIN.slice(1).toLowerCase()) return OCEAN_LIGHT;
  const pinned = LOOK_PALETTE_LIST.find((entry) => entry.accent.slice(1).toLowerCase() === m[1].toLowerCase());
  if (pinned) return pinned.tint;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(255 - (255 - c) * 0.09));
  return `#${ch.map((c) => c.toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

// The ocean look's section cycle: every section Ocean (the open "section colours across a talk"
// decision defaults to one colour; a longer cycle is a one-line change here).
export const SECTION_ACCENTS_OCEAN = [
  { name: "ocean", accent: OCEAN_MAIN, tint: OCEAN_LIGHT, deep: OCEAN_DEEP },
];
// Names a section `{accent=…}`, a statement's accent or the deck `colour:` may give in the ocean look.
// "cobalt" was the house blue, so it IS Ocean here (a talk that wrote `colour: cobalt`, as Deck settings
// does, gets the new blue). The other names keep their hue, with derived strengths.
const OCEAN_NAMED = [
  SECTION_ACCENTS_OCEAN[0],
  { name: "cobalt", accent: OCEAN_MAIN, tint: OCEAN_LIGHT, deep: OCEAN_DEEP },
  ...[...SECTION_ACCENTS, ...SECTION_ACCENTS_GREEN]
    .filter((pair, i, all) => pair.name !== "cobalt" && all.findIndex((p) => p.name === pair.name) === i)
    .map((pair) => ({ ...pair, tint: lightStrengthOf(pair.accent), deep: deepStrengthOf(pair.accent) })),
];

/** Which look a model palette draws: "ocean" (the 0.44 default, also `bold`) or "classic". */
export function deckLookForPalette(palette = "") {
  return palette === "ocean" || palette === "ocean-bold" || palette in LOOK_PALETTES ? "ocean" : "classic";
}

/** The named palette of the ocean look a model palette draws in ("forest" | "slate"), or "" for Ocean itself. */
export function lookPaletteFor(palette = "") {
  return palette in LOOK_PALETTES ? palette : "";
}

/** The companion level of the ocean look: "accent" (default) or "bold" (`palette: bold`). */
export function companionLevelForPalette(palette = "") {
  return palette === "ocean-bold" ? "bold" : "accent";
}

// Map a deck-level palette name to its section-accent cycle. Unknown / unset → default.
export function sectionAccentsForPalette(palette) {
  if (palette in LOOK_PALETTES) return [LOOK_PALETTES[palette]];
  if (deckLookForPalette(palette) === "ocean") return SECTION_ACCENTS_OCEAN;
  return palette === "green" ? SECTION_ACCENTS_GREEN : SECTION_ACCENTS;
}

export function sectionAccentMapForPalette(palette = "") {
  if (palette in LOOK_PALETTES) {
    // The palette's own name and "cobalt" (the name Deck settings writes) are its main colour; "ocean" stays Ocean
    // blue and the other names keep their hue.
    const own = LOOK_PALETTES[palette];
    return new Map([...OCEAN_NAMED.map((pair) => [pair.name, pair]), [own.name, own], ["cobalt", { ...own, name: "cobalt" }]]);
  }
  if (deckLookForPalette(palette) === "ocean") return new Map(OCEAN_NAMED.map((pair) => [pair.name, pair]));
  return new Map(sectionAccentsForPalette(palette).map((pair) => [pair.name, pair]));
}

export function accentForSectionName(name, palette = "") {
  return sectionAccentMapForPalette(palette).get(String(name ?? "").trim().toLowerCase()) || null;
}

// Every accent NAME the deck vocabulary documents, across both palettes — the four names Deck
// settings offers for `colour:` and the four `{bg=…}` tints already share.
export const DECK_ACCENT_NAMES = [...new Set([...SECTION_ACCENTS, ...SECTION_ACCENTS_GREEN].map((pair) => pair.name))];

/**
 * The accent a DECK-LEVEL `colour:` names (Ticket 10).
 *
 * A section's own `{accent=…}` must stay inside its deck palette — the cycle is what makes
 * sections read as one system, and an off-cycle name there is an authoring error worth a warning.
 * A deck `colour:` is different: it is the ONE accent the author picked for the title posters, and
 * Deck settings offers the same four names whatever the palette. Resolving it in the deck's own
 * palette first and then across the rest means `colour: forest` paints forest instead of silently
 * falling back to the cycle's first accent, which is what it did before.
 */
export function accentForDeckColour(name, palette = "") {
  const wanted = String(name ?? "").trim().toLowerCase();
  if (!wanted) return null;
  if (deckLookForPalette(palette) === "ocean") return accentForSectionName(wanted, palette);
  return accentForSectionName(wanted, palette)
    || accentForSectionName(wanted, "green")
    || accentForSectionName(wanted, "")
    || null;
}

// Returns { accent, tint } for a section index (wraps the cycle). The assembly stamps BOTH as
// inline --sec-accent/--sec-tint (plus --accent for back-compat) on the slide <section>.
export function accentForSectionIndex(index, palette = "") {
  const cycle = sectionAccentsForPalette(palette);
  return cycle[((index % cycle.length) + cycle.length) % cycle.length];
}

/**
 * The second and third hue a slide may use beside its section accent (ADR-0039, amending ADR-0005's
 * one-accent rule): the next two entries of the deck palette's section cycle after the accent, so a
 * cobalt section continues emerald then vermilion, a vermilion section cobalt then emerald, and a
 * forest section (green palette) vermilion then cobalt. An accent that is not in the deck's cycle (a
 * deck `colour:` or a statement's pinned accent from the other palette) takes the first two cycle
 * entries that differ from it. Returns two `{ name, accent, tint }` entries. Green and red keep their
 * right/wrong meaning through the fixed --green/--red tokens, not through these hues.
 */
export function extraHuesForAccent(skin, palette = "") {
  // The ocean look colours by count in ONE hue family (Dominik, round 4/5 verdicts: never three unrelated
  // hues): the second element takes the deep strength, the third the main colour again.
  if (deckLookForPalette(palette) === "ocean") {
    const main = skin?.accent || sectionAccentsForPalette(palette)[0].accent;
    const deep = skin?.deep || deepStrengthOf(main);
    const tint = skin?.tint || lightStrengthOf(main);
    return [{ name: `${skin?.name || "ocean"}-deep`, accent: deep, tint }, { name: skin?.name || "ocean", accent: main, tint }];
  }
  const cycle = sectionAccentsForPalette(palette);
  const name = String(skin?.name ?? "").trim().toLowerCase();
  const at = cycle.findIndex((entry) => entry.name === name && entry.accent === skin?.accent);
  if (at >= 0) return [1, 2].map((step) => cycle[(at + step) % cycle.length]);
  const others = cycle.filter((entry) => entry.accent !== skin?.accent);
  return [others[0], others[1] ?? others[0]];
}

// === Title placement (ADR-0023 §2, Dominik's pick A3; replaces the 2026-06-09 title spec) ===
// ONE rule decides where a slide's title goes, and it is registry data, not code:
//
//   override  →  registry regime  →  nothing else.
//
// The REGIME is declared once per layout in src/shared/layout-registry/entries.ts
// (`titleRegime`) and reaches the compiler through the generated trigger dictionary
// (TITLE_REGIME_BY_LAYOUT). There is deliberately no per-layout list in this file and none in
// 07-assembly: adding a layout means adding one registry field.
//
//   sidebar → mode "left"   tint rail (~35vw), title vertically centred, content column centred.
//                           Text layouts: list/plainlist/numbered/iconlist/annotated, stmt-list,
//                           links, statement.
//   top     → mode "top"    title at the top with the hairline rule, the content band centred in
//                           the remaining stage. Every full-band structure: tables, charts,
//                           timelines (ALL modes), flows/processes/steps/cycles, diagrams, code,
//                           traces, equations, grids, cards, columns, icon rows, stats, media,
//                           compare and contrast (the two "vs" panels need the full width, ADR-0039),
//                           copy-visual, list-visual, carousel, embeds.
//   hidden  → mode "hidden" the title is not painted; the navigation h1 stays (quote,
//                           image-quote — and any slide whose title is hidden by {notitle},
//                           {title=off} or the bodyless-statement promotion).
//   own     → mode ""       structural slides that compose their whole stage (title, section,
//                           subsection, closing) — no stamp, no stage rules.
//
// THE TITLE IS NEVER DEMOTED TO A KICKER (ADR-0023 §2). The mono .kicker carries the SECTION
// name only; the compact kicker-title form that cards/copy-visual/carousel used to emit is gone.
export const VALID_SPLITS = new Set(["30", "35", "40", "50"]);

// The regime a layout takes with no author override. Unknown slugs (a layout the registry does
// not declare) return "" — no stamp, exactly as before ADR-0023, so an unregistered layout can
// never be silently restyled.
export function titleRegimeForLayout(layout) {
  return TITLE_REGIME_BY_LAYOUT[layout] ?? "";
}

// Resolve a slide's title placement to { mode: "left"|"top"|"hidden"|"", split: "30"|"35"|"40"|"50" }.
// Author overrides, strongest first (ADR-0011 title-placement / title-display option groups):
//   - {title=side} / {sidebar} forces the rail on ANY layout;
//   - an EXPLICIT {title=top} / {titletop} forces the top bar on ANY layout;
//   - {split=N} (30/35/40/50) tunes the rail and, on its own, asks for a rail;
//   - a title that is not painted at all ({notitle}, {title=off}, the quote default, the bodyless
//     statement promotion) is the hidden regime whatever the layout's class says.
// Only then does the layout's registry regime decide.
export function titlePlacementFor({
  layout,
  attrs = {},
  frameTitle = "top",
  frameTitleExplicit = false,
  titleHidden = false,
}) {
  const wantTop = attrs.titletop === true;
  const rawSplit = attrs.split != null && attrs.split !== true ? String(attrs.split).trim() : "";
  const split = VALID_SPLITS.has(rawSplit) ? rawSplit : "";
  // Author overrides.
  if (frameTitle === "side") return { mode: "left", split: split || "35" };
  if (frameTitleExplicit && frameTitle === "top") return { mode: "top", split: "" };
  if (split && !wantTop) return { mode: "left", split };
  if (wantTop) return { mode: "top", split: "" };
  // Nothing painted → the hidden regime, regardless of class.
  if (titleHidden) return { mode: "hidden", split: "" };
  // Registry regime.
  const regime = titleRegimeForLayout(layout);
  if (regime === "sidebar") return { mode: "left", split: split || "35" };
  if (regime === "top") return { mode: "top", split: "" };
  // A hidden-regime layout whose title the author restored ({title=show}) keeps the rail it has
  // always used for that case.
  if (regime === "hidden") return { mode: "left", split: split || "35" };
  return { mode: "", split: "" };
}

// ADAPTIVE TITLE DENSITY (2026-06-09 refinement 3). A slide that is "mostly a title" — a
// section/stepping divider or a near-empty content slide — should scale its title UP to fill the
// space instead of sitting small in the left rail with vast whitespace. This pure function
// decides, from the slide's rendered body, whether the title is "sparse" (→ enlarge) or not.
//
// Signal: the visible body text length (tags stripped) plus the count of real content blocks. A
// slide reads as SPARSE when it carries essentially no body — no body text beyond a short lead AND
// at most one small block. Content-rich slides (a real list, a figure, a long statement, multiple
// paragraphs) are NEVER sparse, so their titles stay at the normal scale. The threshold is
// deliberately conservative: only genuinely empty/near-empty slides scale up.
//
//   bodyText : the body's text content with HTML tags removed (caller strips), trimmed.
//   blockCount : the number of top-level content blocks rendered into the body (0 for a bare title).
//   hasVisual : true when the body carries a figure/image/svg/iframe/video — a VISUAL slide is
//               "mostly a picture/diagram", not "mostly a title", so it is never sparse even when
//               its text is short (a full-bleed media slide must NOT blow its title up).
// Returns "sparse" | "" (the value stamped as data-title-density; "" = no stamp).
const SPARSE_BODY_TEXT_MAX = 60;   // chars of visible body text below which the slide reads as bare
const SPARSE_BLOCK_MAX = 1;        // at most one small block may be present and still count as sparse
export function titleDensity({ bodyText = "", blockCount = 0, hasVisual = false } = {}) {
  if (hasVisual) return "";
  const text = String(bodyText).replace(/\s+/g, " ").trim();
  if (text.length <= SPARSE_BODY_TEXT_MAX && blockCount <= SPARSE_BLOCK_MAX) return "sparse";
  return "";
}

// Count the visible-text length and top-level block count of a rendered body fragment, for the
// density check above. Strips tags; collapses whitespace. (A tiny build-time helper — the runtime
// never needs it.)
export function bodyDensitySignal(bodyHtml) {
  const html = String(bodyHtml || "");
  const text = html.replace(/<[^>]*>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
  // Top-level blocks ≈ count of block-level opening tags at the start of element runs. We count the
  // common content containers the renderer emits (p, ul, ol, figure, blockquote, div, table, svg,
  // section-ish wrappers). This is a heuristic COUNT, not a parse — good enough for "is it bare?".
  const blockCount = (html.match(/<(?:p|ul|ol|figure|blockquote|div|table|svg|pre|video|iframe|header)\b/gi) || []).length;
  // A VISUAL slide carries an image/diagram/embed — it is mostly a picture, never "mostly a title".
  const hasVisual = /<(?:figure|img|svg|iframe|video)\b/i.test(html);
  return { bodyText: text, blockCount, hasVisual };
}

// Normalize remote video/embed URLs so they actually play.
// YouTube watch/short/embed forms → youtube-nocookie embed; Vimeo → player embed. Both PLAY in
// the standalone single-file HTML opened from file:// (the runtime promotes them to a live iframe
// and never shows the offline fallback for them). Non-video URLs pass through unchanged.
export function normalizeEmbedUrl(rawSrc) {
  const src = String(rawSrc || "").trim();
  if (!src) return src;
  const video = parseVideoEmbed(src);
  if (video && video.kind === "youtube") {
    const query = src.includes("?") ? src.slice(src.indexOf("?") + 1).split("#")[0] : "";
    const params = new URLSearchParams(query);
    params.delete("v");
    // E8: presenter-triggered playback drives the audience iframe through the YouTube IFrame
    // API (iframe.contentWindow.postMessage with {event:"command",func:"playVideo"...}). That
    // API only listens once the embed is loaded with enablejsapi=1, so bake it into every
    // YouTube embed URL at generation time. (The API's own origin handshake is best-effort:
    // we cannot know the serving origin at build time, so we omit `origin`; command messages
    // TO the player still work with enablejsapi alone.) Authored params (e.g. t=42s start time)
    // are preserved verbatim.
    params.set("enablejsapi", "1");
    const tail = params.toString();
    return `https://www.youtube-nocookie.com/embed/${video.id}${tail ? `?${tail}` : ""}`;
  }
  if (video && video.kind === "vimeo") {
    return `https://player.vimeo.com/video/${video.id}`;
  }
  return src;
}

// True when `text` is WHOLLY a single bare http(s) URL (no surrounding prose, no markdown link
// syntax). Used by the lexer to auto-embed a slide whose only content is a URL. A URL embedded
// in a sentence ("see https://… for more") is NOT bare and stays prose.
export function isBareUrl(text) {
  const t = String(text || "").trim();
  if (!t || /\s/.test(t)) return false; // any whitespace → not a lone token
  if (/^!?\[/.test(t)) return false; // markdown image/link syntax handled elsewhere
  return /^https?:\/\/[^\s<>"']+$/i.test(t);
}

// CONCEPT MAP relation parser ({conceptmap}). Each input line is a relation of the form
//   A -label- B
// where the LABEL is wrapped in dashes that are surrounded by whitespace (` -…- `). The spaces
// around the dashes are what distinguish the relation delimiter from hyphens inside a node name
// (so `state-of-the-art -is a- goal` parses as node "state-of-the-art", label "is a", node
// "goal"). Both `-` (hyphen) and `–`/`—` (en/em dash) are accepted as the wrapping dash.
// Returns { nodes, edges, unparsed }:
//   nodes    deduped node labels, in first-seen order (case-sensitive on the trimmed text).
//   edges    [{ from, label, to }] with from/to as node-array indices.
//   unparsed the raw lines that did not match the relation shape (caller warns on each).
const CONCEPT_RELATION_RE = /^(.+?)\s+[-–—]\s*(.+?)\s*[-–—]\s+(.+)$/;
export function parseConceptRelations(items) {
  const nodes = [];
  const index = new Map();
  const edges = [];
  const unparsed = [];
  const idOf = (name) => {
    const key = name.trim();
    if (!index.has(key)) { index.set(key, nodes.length); nodes.push(key); }
    return index.get(key);
  };
  for (const raw of Array.isArray(items) ? items : []) {
    const line = String(raw || "").trim();
    if (!line) continue;
    const m = line.match(CONCEPT_RELATION_RE);
    if (!m) { unparsed.push(line); continue; }
    const from = m[1].trim();
    const label = m[2].trim();
    const to = m[3].trim();
    if (!from || !to) { unparsed.push(line); continue; }
    edges.push({ from: idOf(from), label, to: idOf(to) });
  }
  return { nodes, edges, unparsed };
}

// Spine/pills/horizontal timelines are built for legibility, not density: a single slide holds
// at most a per-mode number of date stops — TIMELINE_STOPS_PER_SLIDE in timeline-layout.mjs,
// derived from the measured text width at the entry size (horizontal: the dense step since
// ticket 08). A longer timeline AUTO-SPLITS into continuation slides of ≤cap stops each (same
// title + a "(2/3)" marker) in flushSlide.

// Density ramp for the spine/pills render. 1–6 stops sit at full size; 7–10 shrink fonts and card
// widths linearly down to ~0.76 so a denser timeline stays on one slide and still reads. Returns
// the multiplier applied as --tl-spine-scale (the CSS multiplies its font/width clamps by it).
export function spineFontScale(stopCount) {
  const n = Math.max(1, Number(stopCount) || 1);
  return n <= 6 ? 1 : Math.max(0.66, Number((1 - (n - 6) * 0.075).toFixed(3)));
}

// A timeline entry is "dated" when it opens with a year, year-range, or decade — these get
// the date-emphasis treatment (date column in accent). Mid-string years (e.g. an era label
// "AI Axial Age — 1936–1973") do NOT count: only a LEADING date marks a real dated entry.
// Recognised: 1936 · 1936–1973 / 1936-73 · 1950s · c. 1940 / ~1940 · and (0.44) a year led by a month
// or a part of the year: Nov 2022 · 30 Nov 2022 · March 2023 · Late 2024 · Early 2025 · Spring 2026.
const TIMELINE_DATE_RE = /^\s*(?:c\.?\s*|~|circa\s+)?((?:(?:\d{1,2}\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+|(?:early|mid|late|spring|summer|autumn|fall|winter)[\s-]+)?\d{4}s?(?:\s*[–-]\s*(?:\d{4}s?|\d{2}s?))?|\d{1,2}(?:st|nd|rd|th)\s+century)\b/i;
export function timelineDateOf(text) {
  const m = String(text).match(TIMELINE_DATE_RE);
  if (m) {
    const date = m[0].trim();
    // Strip the date and a single leading separator (—, –, -, :) so the body reads cleanly.
    const body = String(text).slice(m[0].length).replace(/^\s*[—–:-]\s*/, "").trim();
    return { date, body };
  }
  // EXPLICIT label (2026-06-12): a space-surrounded dash/middot splits `label — body` into a
  // labelled stop even when the label is not a date ("new century — Transformers",
  // "future - Chat for everyone"). The label is capped at 40 chars so a prose dash deep in a
  // sentence never turns the whole entry into a "label". Colons are NOT separators here —
  // too common in prose.
  const sep = String(text).match(/^\s*(.{1,40}?)\s+[—–·-]\s+(\S[\s\S]*)$/);
  if (sep) return { date: sep[1].trim(), body: sep[2].trim() };
  return { date: "", body: String(text).trim() };
}

// Turn raw timeline rows ({indent,text}) into groups: [{label, items:[{date,body}]}].
// Two grouping sources, in priority order:
//   1) INDENTATION — a less-indented row with indented rows beneath it is a group header;
//      the indented rows are its entries. Rows before the first header form a leading
//      ungrouped group (label "").
//   2) UNDATED-HEADER HEURISTIC (flat lists only) — when nothing is indented, an undated
//      row immediately followed by a dated row is a category header; its entries are the
//      dated rows that follow until the next undated row. Rows before the first header are
//      an ungrouped leading group. A list with NO dated rows at all stays a single
//      ungrouped group (never invents headers from undated prose).
export function groupTimelineRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const baseIndent = Math.min(...rows.map((r) => r.indent));
  const isIndented = rows.some((r) => r.indent > baseIndent);
  const entry = (text) => ({ ...timelineDateOf(text) });
  const groups = [];
  const pushGroup = (label) => { groups.push({ label, items: [] }); return groups[groups.length - 1]; };

  if (isIndented) {
    let current = null;
    for (const r of rows) {
      if (r.indent <= baseIndent) {
        // Top-level row. If the NEXT row is more indented, this is a group header; else it
        // is a standalone (ungrouped) entry.
        const idx = rows.indexOf(r);
        const next = rows[idx + 1];
        if (next && next.indent > r.indent) {
          current = pushGroup(r.text.trim());
        } else {
          if (!current || current.label !== "") current = groups.find((g) => g.label === "") || pushGroup("");
          current.items.push(entry(r.text));
        }
      } else {
        if (!current) current = pushGroup("");
        current.items.push(entry(r.text));
      }
    }
    return groups.filter((g) => g.items.length || g.label);
  }

  // Flat list. Apply the undated-header heuristic only if there is at least one dated row.
  const anyDated = rows.some((r) => Boolean(timelineDateOf(r.text).date));
  if (!anyDated) return [{ label: "", items: rows.map((r) => entry(r.text)) }];
  let current = null;
  for (let k = 0; k < rows.length; k += 1) {
    const r = rows[k];
    const dated = Boolean(timelineDateOf(r.text).date);
    const next = rows[k + 1];
    const nextDated = next && Boolean(timelineDateOf(next.text).date);
    if (!dated && nextDated) {
      current = pushGroup(r.text.trim());
    } else {
      if (!current) current = groups.find((g) => g.label === "") || pushGroup("");
      current.items.push(entry(r.text));
    }
  }
  return groups.filter((g) => g.items.length || g.label);
}

// ── Ticket 22: ONE timeline model ─────────────────────────────────────────────────────────────
// Every timeline source — a plain dated list (`- 2022: ChatGPT launches`), the `**Timeline:**`
// block, a nested outline (`- 2022` / `  - ChatGPT launches`) — yields the SAME model: an ordered
// list of STOPS, each `{ date, text, details, category }`. `date` is the marker the reader sees
// attached to the stop's text; `details` are further lines under the same stop (the dynamic mode's
// detail card, a card's extra lines); `category` is set only when the author grouped dated stops
// under an undated header ("Research" → 2022, 2024 …). Renderers read stops; `groups`/`items`
// survive on the block for older consumers and are DERIVED from the stops.
//
// From groups (groupTimelineRows) to stops:
//   • an unlabelled group: every item is its own stop (its leading date is the marker);
//   • a labelled group whose items ALL carry dates: the label is a CATEGORY; each item is a stop;
//   • any other labelled group: the label IS the stop's date (the marker text as authored —
//     "30 Nov 2022" counts even though timelineDateOf() does not parse it); the first item is the
//     stop's text and the remaining items its detail lines (an item's own date leads its line).
export function timelineStopsFromGroups(groups) {
  const stops = collectTimelineStops(groups);
  // Mutation switch for scripts/test-timeline-modes.mjs: reinstate the Ticket 22 defect (every
  // entry of a dated list folded into ONE stop) so the gate can prove it catches the collapse.
  if (process.env.TW_REINSTATE_TIMELINE_DEFECT === "1" && stops.length > 1) {
    return [{ date: stops[0].date, text: stops.map((s) => s.text || s.date).join(" · "), details: [], category: "" }];
  }
  return stops;
}

function collectTimelineStops(groups) {
  const stops = [];
  const lineOf = (it) => (it.date && it.body ? `${it.date} — ${it.body}` : (it.body || it.date || "")).trim();
  for (const g of Array.isArray(groups) ? groups : []) {
    const label = String(g.label || "").trim();
    const items = Array.isArray(g.items) ? g.items : [];
    if (!label) {
      for (const it of items) stops.push({ date: String(it.date || "").trim(), text: String(it.body || "").trim(), details: [], category: "" });
      continue;
    }
    if (items.length && items.every((it) => it.date)) {
      for (const it of items) stops.push({ date: String(it.date).trim(), text: String(it.body || "").trim(), details: [], category: label });
      continue;
    }
    const [first, ...rest] = items;
    stops.push({
      date: label,
      text: first ? lineOf(first) : "",
      details: rest.map(lineOf).filter(Boolean),
      category: ""
    });
  }
  return stops;
}

// The group view the mode renderers draw from: by CATEGORY when the author grouped dated stops
// under headers (each item keeps its date), else ONE group per stop with the date as the group
// label and the text + detail lines as undated entries. Both source forms therefore render
// identically in every mode.
export function timelineGroupsForRender(stops) {
  const list = Array.isArray(stops) ? stops : [];
  if (list.some((s) => s.category)) {
    const groups = [];
    for (const s of list) {
      const label = s.category || "";
      let g = groups.length && groups[groups.length - 1].label === label ? groups[groups.length - 1] : null;
      if (!g) { g = { label, items: [] }; groups.push(g); }
      g.items.push({ date: s.date, body: s.text });
      for (const d of s.details) g.items.push({ date: "", body: d });
    }
    return groups;
  }
  return list.map((s) => ({
    label: s.date,
    items: [{ date: "", body: s.text }, ...s.details.map((d) => ({ date: "", body: d }))].filter((it) => it.body)
  }));
}

// Flat entries (compact mode, `items` back-compat): one dated row per stop, detail lines as
// undated rows beneath it.
export function timelineEntriesFromStops(stops) {
  return (Array.isArray(stops) ? stops : []).flatMap((s) => [
    { date: s.date, body: s.text },
    ...s.details.map((d) => ({ date: "", body: d }))
  ]);
}

// The block fields every timeline source emits. Change the model here and the lexer, the plain-
// list conversion and the continuation splitter all follow.
export function timelineBlockFields(rows) {
  const groups = groupTimelineRows(rows);
  return timelineBlockFieldsFromStops(timelineStopsFromGroups(groups));
}

export function timelineBlockFieldsFromStops(stops) {
  const view = timelineGroupsForRender(stops);
  const items = timelineEntriesFromStops(stops).map((it) => (it.date && it.body ? `${it.date} — ${it.body}` : it.body || it.date)).filter(Boolean);
  return { stops, groups: view, items };
}

// Auto-select a presentation mode for a grouped timeline. Explicit {timeline=…} always wins
// (handled by the caller). Heuristic: a grouped timeline with 2–4 groups and many entries
// becomes columns (a tall grouped rail overflows; columns spend width instead); otherwise
// the vertical rail. Flat/ungrouped timelines stay on the rail.
export function autoTimelineMode(groups) {
  const realGroups = groups.filter((g) => g.label);
  const totalItems = groups.reduce((n, g) => n + g.items.length, 0);
  // Visual rows = entries + their headers; that height is what overflows a tall rail.
  const rows = totalItems + realGroups.length;
  if (realGroups.length >= 2 && realGroups.length <= 4 && rows > 8) return "columns";
  return "rail";
}

// The line starts that end a paragraph in the lexer. The outline reader in quote-forms.mjs uses the
// same pattern to find the paragraph that quoteFromQuotedParagraph promotes.
export const PARAGRAPH_STOP_RE = new RegExp(/^([>|!#]|[-*]\s|\d+[.)]\s|\[(Embed|Simulation|Video):|\*\*Timeline)/i.source + "|" + VIDEO_MARKER_RE.source, "i");

// G1 — straight-/curly-quote promotion. Dominik styles quotes with `>`, but sometimes a
// quotation is written as a plain paragraph that simply BEGINS with a double quote. Such a
// paragraph is promoted to a real quote block (so it gets the same quote device + serif
// treatment as `>`), with the outer quotation marks STRIPPED — the styling provides them.
//
// Trigger (deliberately strict to avoid false positives):
//   • text, trimmed, must START with a straight `"` or curly opening `“` double quote, AND
//   • a matching closing double quote (`"` or `”`) must appear, AND
//   • after the closing quote only an optional short tail is allowed: trailing sentence
//     punctuation, and/or an attribution introduced by an em/en dash or a parenthetical.
//
// Does NOT trigger on: apostrophes / single quotes (`'…'`), a paragraph where the double
// quote appears only mid-string (it does not open the paragraph), or an unterminated quote
// (open `"` with no close). A bracketed editorial insertion inside the quote — e.g.
// "the least efficient image generation model [uses] around half a [smartphone] charge" —
// is fine: the close quote is still the last quote character.
//
// Returns { text, cite } on success (text has the outer quotes stripped; cite may be ""),
// or null when the paragraph is not a wholly-quoted statement.
const DOUBLE_QUOTE_CLOSE = { '"': '"', '“': '”', '„': '“', '«': '»' };

/** Pairs anywhere in prose, for an explicit choice of Quote. */
export function hasDoubleQuotedText(text) {
  const pairs = /"([^"\n]+)"|“([^“”\n]+)”|„([^„“\n]+)“|«([^«»\n]+)»/g;
  for (const pair of text.matchAll(pairs)) {
    if ((pair[1] ?? pair[2] ?? pair[3] ?? pair[4]).trim()) return true;
  }
  return false;
}

export function quoteFromQuotedParagraph(rawText, extendedMarks = false) {
  const text = String(rawText ?? "").trim();
  if (!text) return null;
  const open = text[0];
  const close = DOUBLE_QUOTE_CLOSE[open];
  if (!close || (!extendedMarks && open !== '"' && open !== '“')) return null;
  // Preserve existing paragraphs that mix English straight and curly marks.
  const closeIdx = open === '"' || open === "“"
    ? Math.max(text.lastIndexOf('"'), text.lastIndexOf("”"))
    : text.lastIndexOf(close);
  if (closeIdx <= 0) return null; // no close, or close === open position
  const inner = text.slice(1, closeIdx).trim();
  if (!inner) return null;
  if (extendedMarks) {
    // Two separate quoted words are not one quotation wrapped around the paragraph.
    if (open === close && inner.includes(close)) return null;
    let depth = 0;
    for (const mark of inner) {
      if (mark === open) depth += 1;
      else if (mark === close && --depth < 0) return null;
    }
    if (depth !== 0) return null;
  }
  // The quoted span must contain real content with no further UNescaped paragraph break;
  // a stray opening-only quote that never closes is excluded by closeIdx > 0 above.
  let tail = text.slice(closeIdx + 1).trim();
  // Strip a single trailing sentence punctuation that sometimes sits outside the close quote.
  tail = tail.replace(/^[.,;:!?]+\s*/, "").trim();
  let cite = "";
  if (tail) {
    // The only tail we accept is an attribution: an em/en/hyphen dash lead, or a
    // parenthetical source. Anything else means the "quote" is only part of a larger
    // sentence (mid-paragraph quote) and must NOT be promoted.
    const dash = tail.match(/^[—–-]\s*(.+)$/);
    const paren = tail.match(/^\(([^)]+)\)\.?$/);
    if (dash) cite = dash[1].trim();
    else if (paren) cite = paren[1].trim();
    else return null;
  }
  return { text: inner, cite };
}

// =============================================================================
// ADR-0023 §4 — A WHOLLY BOLD PARAGRAPH IS A CLAIM (C1 default, C2 as an option)
// =============================================================================
// Dominik writes his one-line point as `**…**`. ADR-0005 reserves bold for a DELIBERATE INLINE
// highlight, so a whole-bold paragraph is not "a bold paragraph" — it is a CLAIM, and the claim
// is carried by SIZE (C1) or by a section-accent BAR (C2), never by weight.

/** The two sanctioned claim treatments. `plain` is C1 (the default), `bar` is C2. */
export const CLAIM_STYLES = ["plain", "bar"];

// Recogniser, deliberately strict (mirrors quoteFromQuotedParagraph above):
//   • the paragraph, trimmed, must OPEN and CLOSE with the same marker pair (`**` or `__`), and
//   • the span between them must carry no further marker pair — `**a** and **b**` is ordinary
//     prose with two inline highlights, not a claim, and
//   • sentence punctuation may sit INSIDE the markers (`**Point.**`) or OUTSIDE them
//     (`**Point**.`); either way the claim text keeps it.
// Returns the claim text with the markers consumed, or null when the paragraph is not a claim.
export function claimFromBoldParagraph(rawText) {
  const text = String(rawText ?? "").trim();
  if (text.length < 5) return null;
  const m = text.match(/^(\*\*|__)([\s\S]+?)\1([.,;:!?…]*)$/);
  if (!m) return null;
  const inner = m[2].trim();
  if (!inner || inner.includes(m[1])) return null;
  return `${inner}${m[3]}`;
}

/**
 * Resolve the claim treatment for one slide: slide token (`{claim=plain|bar}`) → deck frontmatter
 * (`claim_style:`) → `plain`. Anything unrecognised falls through to the next level, so a typo
 * degrades to house style rather than to an unstyled paragraph.
 */
export function resolveClaimStyle(attrs, meta) {
  const token = String(attrs?.claim ?? "").trim().toLowerCase();
  if (CLAIM_STYLES.includes(token)) return token;
  const deck = String(meta?.claim_style ?? meta?.["claim-style"] ?? "").trim().toLowerCase();
  if (CLAIM_STYLES.includes(deck)) return deck;
  return "plain";
}

// Block containers a claim can be nested inside. Walking exactly these keys (rather than every
// property) keeps the walk cheap and predictable on a model that also carries lists of strings.
const BLOCK_CONTAINER_KEYS = ["blocks", "cards", "cells", "halves", "carousel"];

function mapClaimBlocks(node, style) {
  if (Array.isArray(node)) {
    const mapped = node.map((item) => mapClaimBlocks(item, style));
    return mapped.some((item, index) => item !== node[index]) ? mapped : node;
  }
  if (!node || typeof node !== "object") return node;
  let next = node;
  if (node.type === "claim") next = { ...node, type: "paragraph", claim: true, claimStyle: style };
  for (const key of BLOCK_CONTAINER_KEYS) {
    const child = next[key];
    if (!Array.isArray(child)) continue;
    const mapped = mapClaimBlocks(child, style);
    if (mapped === child) continue;
    if (next === node) next = { ...node };
    next[key] = mapped;
  }
  return next;
}

/**
 * RENDER-TIME view of a slide: every `claim` block becomes a paragraph carrying `claim: true` and
 * the slide's resolved `claimStyle`.
 *
 * The MODEL keeps the `claim` type (the corpus census and the projections read it), but every
 * composition decision in 06/07 — cards source lines, timeline comments, statement copy, the
 * media slot — is written against `paragraph`. Normalising once at the render entry point means a
 * claim occupies exactly the slot its bold paragraph occupied yesterday; only its own markup
 * changes. Returns the SAME object when the slide carries no claim, so nothing is copied for the
 * overwhelming majority of slides.
 */
export function withRenderedClaims(slide) {
  if (!slide || typeof slide !== "object") return slide;
  const style = CLAIM_STYLES.includes(slide.claimStyle) ? slide.claimStyle : "plain";
  return mapClaimBlocks(slide, style);
}

// =============================================================================
// ADR-0023 §5 — ONE QUOTE ATTRIBUTION FOLD, BOTH QUOTE PATHS (D1)
// =============================================================================

/**
 * The attribution that follows a quote block on its OWN line (not `>`-prefixed):
 *
 *     > A quote.
 *     — Project manager, 2025
 *
 * Called by BOTH quote paths — the `>` blockquote and the promoted wholly-quoted paragraph — so a
 * quote is self-contained however it was written. `lines` is the lexer's line array and `index`
 * the position just past the quote; blank lines in between are skipped.
 *
 * Two forms fold, and only two:
 *   • an em/en-dash lead (`— Name`, `– Name`);
 *   • a LONE bullet (`- Name`, `* Name`, `+ Name`) whose next content line is not also a bullet —
 *     a real 2+ item list following a quote stays a list. (A hyphen would otherwise collide with
 *     bullet syntax, which is why the lone-bullet guard is the only safe hyphen case.)
 *
 * Returns `{ cite, nextIndex }`; with nothing to fold, `cite` is "" and `nextIndex === index`.
 */
export function foldQuoteAttribution(lines, index) {
  let j = index;
  while (j < lines.length && lines[j].trim() === "") j += 1;
  if (j >= lines.length) return { cite: "", nextIndex: index };
  const candidate = lines[j].trim();
  if (/^[—–]\s+\S/.test(candidate)) {
    return { cite: candidate.replace(/^[—–]\s*/, ""), nextIndex: j + 1 };
  }
  if (
    /^[-*+]\s+\S/.test(candidate)
    && !(j + 1 < lines.length && /^[-*+]\s+\S/.test(lines[j + 1].trim()))
  ) {
    return { cite: candidate.replace(/^[-*+]\s*/, ""), nextIndex: j + 1 };
  }
  return { cite: "", nextIndex: index };
}

// Cites and titles are compared on meaning, not on typography: case, runs of whitespace and a
// leading attribution dash are all noise.
function normaliseAttribution(value) {
  return String(value ?? "").trim().replace(/^[—–-]\s*/, "").replace(/\s+/g, " ").toLowerCase();
}

function visitBlocks(node, visit) {
  if (Array.isArray(node)) {
    for (const item of node) visitBlocks(item, visit);
    return;
  }
  if (!node || typeof node !== "object") return;
  if (typeof node.type === "string") visit(node);
  for (const key of BLOCK_CONTAINER_KEYS) if (Array.isArray(node[key])) visitBlocks(node[key], visit);
}

/**
 * ADR-0023 §5 rule 2 — a quote with no attribution takes the SLIDE TITLE as its cite, and records
 * that it did (`citeFromTitle`). Applied to the model (not at render) so the corpus census, the
 * projections and the handout all see the attribution the slide actually makes. Mutates in place,
 * like the timeline-mode wiring beside it; returns the block count it filled.
 */
export function applyQuoteTitleAttribution(blocks, title) {
  const cite = String(title ?? "").trim();
  if (!cite) return 0;
  let filled = 0;
  visitBlocks(blocks, (block) => {
    if (block.type !== "quote" || String(block.cite ?? "").trim()) return;
    // A practice quotation (a `>` line carrying a key cap, ticket 05) is an instruction, not a
    // quotation: it is never attributed, so the slide keeps its visible title.
    if (block.practice) return;
    block.cite = cite;
    block.citeFromTitle = true;
    filled += 1;
  });
  return filled;
}

/**
 * ADR-0023 §5 rule 3 — does any quote on this slide attribute itself to the slide's own title
 * (authored that way, or filled in by rule 2)? When it does, painting the title repeats the cite,
 * so the caller hides it (navigation text kept).
 */
export function quoteCiteEqualsTitle(slide) {
  const title = normaliseAttribution(slide?.title);
  if (!title) return false;
  let match = false;
  visitBlocks(slide?.blocks, (block) => {
    // A split quote (ADR-0023 §9) carries the cite on its last part only; every part records the
    // whole quote's cite in `quotePart.cite`, so the title regime holds across all of them.
    const cite = block.type === "quote" ? (block.cite || block.quotePart?.cite) : "";
    if (block.type === "quote" && normaliseAttribution(cite) === title) match = true;
  });
  return match;
}

// The WELL-KNOWN speakers a `trace` fenced block recognises, each mapped to a CSS class and a
// default label. A trace is a role-tagged transcript of ANY turn-taking exchange — an agentic
// loop (user speaks, harness assembles a prompt, model reasons and emits tool calls, tools
// return results, the model replies), an interview, a two-person dialogue, a debate. The known
// AI-loop roles below get their established colours so agent traces stay legible at a glance;
// `assistant` is an alias for `model` (shared line colour) so generic chat transcripts read
// naturally too. ANY OTHER speaker label is allowed and is auto-assigned a stable distinct
// colour per name within the slide (see autoSpeakerClass). The set is exported so the renderer
// and tests can ask "is this a special-styled role?".
export const TRACE_ROLES = {
  user: { cls: "user", label: "USER" },
  harness: { cls: "harness", label: "HARNESS" },
  model: { cls: "model", label: "MODEL" },
  assistant: { cls: "model", label: "ASSISTANT" },
  reasoning: { cls: "reasoning", label: "MODEL · reasoning" },
  tool: { cls: "tool", label: "TOOL RESULT" }
};

// Number of auto-colour buckets for arbitrary (non-well-known) speakers. Each distinct speaker
// name seen in a slide maps to one of these via a deterministic hash, so the same name always
// gets the same colour within (and across) decks, and distinct names spread across the palette.
// The matching `.trace .role.speaker-0`…`speaker-N` CSS lives in the popup template.
export const TRACE_SPEAKER_BUCKETS = 8;

// Stable hash of a speaker name → bucket index in [0, TRACE_SPEAKER_BUCKETS). Deterministic
// (build-to-build, deck-to-deck) so colours never drift. Case/space-insensitive so "John" and
// "john " collide on purpose (same person).
export function speakerBucket(name) {
  const key = String(name || "").trim().toLowerCase();
  let h = 0;
  for (let k = 0; k < key.length; k += 1) h = (h * 31 + key.charCodeAt(k)) >>> 0;
  return h % TRACE_SPEAKER_BUCKETS;
}

// CSS class for an arbitrary speaker label: `speaker-<bucket>`. Well-known roles use their own
// class (TRACE_ROLES[...].cls) and never reach this.
export function autoSpeakerClass(name) {
  return `speaker-${speakerBucket(name)}`;
}

// The speaker-label rule (resolves the colon ambiguity precisely):
//   A turn HEADER is a line that begins (after optional indent) with a LABEL followed by `:`.
//   A LABEL is a short token of label-safe characters only — letters, digits, spaces, and
//   `.`, `-`, `_` — with NO sentence/terminal punctuation and NO brackets/quotes/symbols. It is
//   bounded: at most 32 characters and at most 4 whitespace-separated words. So `John:`,
//   `Interviewer:`, `Dr. Smith:`, `user:`, `harness: HARNESS → MODEL` all open turns, while
//   `[system: tools]` (leading `[`), `I think: maybe` (label too long / not at clear boundary →
//   in practice "I think" is 2 words but the colon test still fires; guarded below by the
//   label-safe charset which `I think` passes — so we additionally require the whole pre-colon
//   run to be the label and treat any line WITHOUT a leading label-colon as a continuation).
// Returns the matched { rawLabel, after } or null. `after` is the text after the first colon
// (may be empty). Only the FIRST `:` splits; later colons in `after` are never re-split.
const LABEL_SAFE = /^[A-Za-z0-9 ._-]+$/;
// A label on its OWN line (colon ends the line) is unambiguously a turn header in a trace, so it
// may be a descriptive role with a parenthetical — "System Prompt (human-written):",
// "Model Completion (machine-written, 10 tries):". Looser charset + bounds, but still guarded.
const LABEL_SAFE_HEADING = /^[A-Za-z0-9 .,_()/→-]+$/;
function matchSpeakerHeader(line) {
  const colon = line.indexOf(":");
  if (colon === -1) return null;
  // Everything before the first colon, with surrounding whitespace removed for the label test.
  const rawLabel = line.slice(0, colon).trim();
  if (!rawLabel) return null; // a leading bare `:` is not a header
  const after = line.slice(colon + 1).trim();
  if (after === "") {
    // Colon-terminated label line. Permit a longer, parenthetical descriptive label, but only
    // when it reads like a LABEL not prose: starts with a capital/digit OR is a known role, and
    // stays bounded. This admits "Model Completion (machine-written, 10 tries):" while rejecting a
    // lowercase body line that merely ends in a colon ("and then it said:").
    const looksLikeLabel = /^[A-Z0-9]/.test(rawLabel)
      || Object.prototype.hasOwnProperty.call(TRACE_ROLES, rawLabel.toLowerCase());
    if (looksLikeLabel && rawLabel.length <= 64 && rawLabel.split(/\s+/).length <= 8 && LABEL_SAFE_HEADING.test(rawLabel)) {
      return { rawLabel, after: "" };
    }
    return null;
  }
  // Inline `Label: body` — keep the strict short-label rule so a sentence with a mid-line colon
  // is never mistaken for a turn header.
  if (rawLabel.length > 32) return null; // too long to be a speaker name → continuation/body
  if (rawLabel.split(/\s+/).length > 4) return null; // more than 4 words → a sentence, not a label
  if (!LABEL_SAFE.test(rawLabel)) return null; // brackets/quotes/punctuation → not a label
  return { rawLabel, after };
}

// Parse the raw lines of a ```trace block into speaker-tagged turns.
//
// A turn HEADER is either:
//   1. `Speaker: content` — any label-safe speaker name (see matchSpeakerHeader) followed by `:`.
//      For an ARBITRARY speaker the content after the colon is the turn BODY (so a one-line
//      `John: I like this movie.` is a complete turn). For a WELL-KNOWN role the content after
//      the colon is a custom DISPLAY LABEL, not body — `harness: HARNESS → MODEL` keeps the
//      author's arrow label; the body comes from the following lines. This preserves the
//      established `role: DISPLAY` syntax exactly while letting plain dialogue read naturally.
//   2. A bare WELL-KNOWN role on its own line (`user`, `reasoning`, …), optionally with a custom
//      label after `|` (`model | MODEL → USER`). Falls back to the role's default label.
//
// Any line that is NOT a header CONTINUES the current turn's body, preserved verbatim (interior
// whitespace kept; mid-sentence colons are never re-split because only line-leading label-colons
// open turns). Lines before the first header are ignored.
//
// Returns `[{ role, cls, label, body, known }]` where `known` flags a well-known role and `cls`
// is the role's class (well-known) or `speaker-<bucket>` (arbitrary, auto-coloured per name).
/**
 * True when parseTrace opens a turn on this line (a bare well-known role, or a speaker header). The
 * editor's lossless trace rows (simulation-segments.mjs) split on exactly this test.
 */
export function isTraceHeaderLine(line) {
  const bare = String(line).match(/^\s*([A-Za-z]+)\s*(?:\|\s*(.*?))?\s*$/);
  const bareRole = bare ? bare[1].toLowerCase() : null;
  if (bareRole && Object.prototype.hasOwnProperty.call(TRACE_ROLES, bareRole) && String(line).indexOf(":") === -1) return true;
  return matchSpeakerHeader(String(line)) !== null;
}

export function parseTrace(lines) {
  const turns = [];
  let current = null;
  for (const line of lines) {
    // Bare well-known role on its own line, optionally `role | Custom Label` (no colon form).
    const bare = line.match(/^\s*([A-Za-z]+)\s*(?:\|\s*(.*?))?\s*$/);
    const bareRole = bare ? bare[1].toLowerCase() : null;
    const header = matchSpeakerHeader(line);
    if (bareRole && Object.prototype.hasOwnProperty.call(TRACE_ROLES, bareRole) && line.indexOf(":") === -1) {
      const def = TRACE_ROLES[bareRole];
      const label = (bare[2] && bare[2].trim()) || def.label;
      current = { role: bareRole, cls: def.cls, label, known: true, bodyLines: [] };
      turns.push(current);
    } else if (header) {
      const roleKey = header.rawLabel.toLowerCase();
      const known = Object.prototype.hasOwnProperty.call(TRACE_ROLES, roleKey);
      if (known) {
        // Established `role: X` — X is a custom LABEL only when it reads like one (short,
        // no sentence shape). `user: Summarise unread email.` is a MESSAGE, not a label —
        // treating it as a label silently swallowed the body (Gate-4, 2026-07-11).
        const def = TRACE_ROLES[roleKey];
        const after = header.after || "";
        const looksLikeBody = after && (after.length > 32 || /[.!?]$/.test(after) || after.split(/\s+/).length > 4);
        const label = !looksLikeBody && after ? after : def.label;
        current = { role: roleKey, cls: def.cls, label, known: true, bodyLines: looksLikeBody ? [after] : [] };
        turns.push(current);
      } else {
        // Arbitrary speaker — the label IS the speaker name; content after colon starts the body.
        current = {
          role: header.rawLabel,
          cls: autoSpeakerClass(header.rawLabel),
          label: header.rawLabel,
          known: false,
          bodyLines: header.after ? [header.after] : []
        };
        turns.push(current);
      }
    } else if (current) {
      current.bodyLines.push(line);
    }
  }
  return turns.map((t) => ({
    role: t.role,
    cls: t.cls,
    label: t.label,
    known: t.known,
    body: t.bodyLines.join("\n").replace(/^\n+|\n+$/g, "")
  }));
}
