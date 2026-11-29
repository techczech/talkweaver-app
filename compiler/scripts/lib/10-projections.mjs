import { slideAccentsBySection, slideObjectPaint } from "./slide-paint.mjs";
import { createHash } from "node:crypto";
import { parseTagsValue } from "./12-outline-edit.mjs";
import { UNDERLINE_SOURCE, keyCapsToText } from "./00-inline-protection.mjs";
import { imagePlacementsForSlide } from "./image-placement.mjs";
import { automaticListStyle } from "./05-icons.mjs";

// ----------------------------------------------------------------------------
// PER-SLIDE PROJECTIONS (P1 integration bridge — the safe, non-destructive half).
//
// After a deck is modelled, emit one JSON record per slide into
// `app/per-slide-projections.jsonl`. This is an inert build ARTEFACT consumed by
// P3 (the Slide Library + Element Library); the source Outline is NEVER modified
// here (no `{#id}` write-back — that is a separate, held step). Field names are
// aligned with the canonical PPT schema / ppt-archive registry (role values,
// `content_hash`, per-element `hash`) so html-built decks index alongside the 703
// extracted decks without a translation layer.
//
// `id_source` records whether the `slide_id` was stamped into the Outline
// (`"stamped"`) or DERIVED for the projection only (`"auto"`); the future
// write-back step upgrades derived ids to stamped without changing the schema.
// ----------------------------------------------------------------------------

// Strip the small subset of inline markdown the renderer understands so projected
// text reads like the rendered slide (links → their label, ++underline++ → its
// text via the renderer's own boundary rule, **/*/`/~~ dropped; ==highlight==
// deliberately kept).
// =============================================================================
// 10. Per-slide projections — stable per-slide records for the Slide Library
// =============================================================================

// ++underline++ → its inner text, using the exact boundary-aware rule the renderer
// applies (exported here so the two never drift); `C++`, `i++ and j++`,
// `a ++ b ++ c` and a lone `++` stay literal.
const UNDERLINE_TO_TEXT = new RegExp(UNDERLINE_SOURCE, "g");

function stripInlineMarkdown(value) {
  return keyCapsToText(String(value == null ? "" : value)) // <kbd>⌘K</kbd> → ⌘K
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")            // images → nothing
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")          // links → label
    .replace(UNDERLINE_TO_TEXT, "$1")                 // ++underline++ → its text
    .replace(/[*_~`]+/g, "")                          // bold / italic / code / strike marks
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeProjectionText(value) {
  return stripInlineMarkdown(value).toLowerCase();
}

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

// The source adapter records these before full compilation replaces media paths with data URIs.
// `quoteFormSet` (quote forms, ticket 10) is left out with the source and notes: it is read only by the phone text
// (slide-script.mjs) and paints nothing (the form the slide is drawn in is already in its blocks), so a quote slide
// that had a form before that ticket keeps the picture key, and the thumbnail, it had.
export function pictureKeyForSlide(slide, mediaDigests = []) {
  // The heading line is an address, not artwork; moving a slide keeps its picture key.
  const { sourceLine: _sourceLine, designContent: _designContent, ...picture } = slide;
  const renderKey = JSON.stringify(picture, (k, v) =>
    k === "id" || k === "sourceMarkdown" || k === "scriptSourceMarkdown" || k === "notes" || k === "tags" || k === "quoteFormSet" ? undefined : v
  );
  return `sha256-${sha256Hex(mediaDigests.length ? JSON.stringify([renderKey, mediaDigests]) : renderKey)}`;
}

// Flatten a (possibly nested) list to its item strings. v2 lists carry `items`
// (top-level strings) + parallel `children` arrays; feature-lists carry `items`
// which may be strings or `{text}` objects.
function flattenListItems(block) {
  const out = [];
  const walk = (items, children) => {
    (items || []).forEach((item, index) => {
      const text = typeof item === "string" ? item : (item?.text || "");
      if (text) out.push(text);
      const kids = Array.isArray(children) ? children[index] : item?.children;
      if (Array.isArray(kids) && kids.length) {
        walk(kids.map((k) => (typeof k === "string" ? k : k?.text || "")), kids.map((k) => k?.children));
      }
    });
  };
  walk(block.items, block.children);
  return out;
}

// Plain-text extraction for one content block. Returns "" for blocks that carry
// no readable text (a bare image with no alt/caption). Used for both the slide
// text excerpt/word count and per-element excerpts/hashes.
function blockText(block) {
  if (!block || typeof block !== "object") return "";
  switch (block.type) {
    case "paragraph":
    // ADR-0023 §4: a claim is a wholly bold paragraph — same readable text, same excerpt.
    case "claim":
    case "subheading":
    case "heading":
    case "title":
      return stripInlineMarkdown(block.text);
    case "quote": {
      const body = Array.isArray(block.paragraphs) && block.paragraphs.length
        ? block.paragraphs.join(" ")
        : block.text || "";
      return stripInlineMarkdown([body, block.cite].filter(Boolean).join(" — "));
    }
    case "list":
    case "feature-list":
      return flattenListItems(block).map(stripInlineMarkdown).join(" ");
    case "image":
      return stripInlineMarkdown([block.alt, block.caption].filter(Boolean).join(" "));
    case "image-row":
      return (block.images || []).map((img) => blockText(img)).filter(Boolean).join(" ");
    case "table": {
      const cells = [];
      for (const row of [block.header, ...(block.rows || [])]) {
        for (const cell of (row || [])) cells.push(typeof cell === "string" ? cell : cell?.text || "");
      }
      return stripInlineMarkdown(cells.filter(Boolean).join(" "));
    }
    case "code":
      return String(block.text || "");
    case "smartart":
    case "flow":
    case "pyramid":
    case "orgchart":
    case "mindmap":
    case "system-map":
      return (block.nodes || []).map((n) => stripInlineMarkdown(typeof n === "string" ? n : n?.text || "")).filter(Boolean).join(" ");
    case "conceptmap":
      return (block.edges || []).map((e) => [e?.from, e?.label, e?.to].filter(Boolean).join(" ")).join(" ");
    case "timeline":
      return (block.items || []).map(stripInlineMarkdown).filter(Boolean).join(" ");
    case "contrast": {
      const pairs = (block.pairs || []).map((pair) => stripInlineMarkdown(JSON.stringify(pair))).join(" ");
      const descendants = (block.pairChildren || []).flatMap((sides) => sides.flatMap((nodes) =>
        flattenListItems({ items: nodes }).map(stripInlineMarkdown)
      )).join(" ");
      return [pairs, descendants].filter(Boolean).join(" ");
    }
    case "tiles":
      return (block.items || block.pairs || []).map((x) => stripInlineMarkdown(typeof x === "string" ? x : x?.text || JSON.stringify(x))).join(" ");
    case "cards":
      return (block.cards || []).map((c) => [stripInlineMarkdown(c.title), ...(c.blocks || []).map(blockText)].filter(Boolean).join(" ")).join(" ");
    case "embed":
    case "video":
    case "audio":
    case "qr":
    case "action":
    case "actions":
      return "";
    default:
      return stripInlineMarkdown(block.text || "");
  }
}

// Map a content block to a reusable Element-Library type (ADR-0013 typed units).
// Returns null for blocks that are not catalogued at v0 (embeds, bare media rows,
// actions, QR). `box`/`slide` are coarser subtrees handled at the slide level.
const VISUALISATION_BLOCK_TYPES = new Set([
  "smartart", "flow", "pyramid", "orgchart", "mindmap",
  "conceptmap", "system-map", "timeline", "tiles", "contrast"
]);
function elementTypeForBlock(block) {
  if (!block || typeof block !== "object") return null;
  if (block.type === "image") return "image";
  if (block.type === "quote") return "quote";
  if (block.type === "list" || block.type === "feature-list") return "bullet-list";
  if (VISUALISATION_BLOCK_TYPES.has(block.type)) return "visualisation";
  if (block.type === "cards") return "box";
  return null;
}

function shortExcerpt(text, max = 120) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

// Build the `elements: [...]` array for one slide (Element Library seed, v0). Each
// catalogued block becomes `{type, hash, excerpt}` where hash is sha256 of the
// element's own normalised text — content-addressed so the same quote/list/image
// across decks collides, exactly like the slide-level content_hash.
function buildSlideElements(slide) {
  const elements = [];
  for (const block of (slide.blocks || [])) {
    const type = elementTypeForBlock(block);
    if (!type) continue;
    const text = blockText(block);
    // An image with no alt/caption still has reuse identity via its src.
    const hashInput = type === "image" && !text ? `image:${block.src || ""}` : normalizeProjectionText(text);
    if (!hashInput) continue;
    elements.push({
      type,
      hash: `sha256-${sha256Hex(hashInput)}`,
      excerpt: shortExcerpt(text || block.src || "")
    });
  }
  return elements;
}

function countBlocks(slide, predicate) {
  return (slide.blocks || []).filter(predicate).length;
}

function widgetTitles(blocks) {
  return (blocks ?? []).flatMap((block) => [
    ...(block?.pageTitle ? [block.pageTitle] : []),
    ...widgetTitles(block?.blocks),
    ...(block?.cards ?? []).flatMap((card) => widgetTitles(card.blocks))
  ]);
}

// Use the content before a layout can turn a list into objects such as icon-row nodes.
export function hasDesignContent(blocks) {
  return blocks.some((block) => {
    switch (block?.type) {
      case "list":
      case "feature-list": return Boolean(block.items?.length);
      case "table": return Boolean(block.header?.length || block.rows?.length);
      case "image": return true;
      case "image-row": return Boolean(block.images?.length);
      case "claim":
      case "paragraph": return Boolean(block.text?.trim());
      default: return false;
    }
  });
}

// Build one projection record per slide. `model.slides` is the rich modelled deck
// (markdown-outline / source-project / canonical-ppt / learnweaver adapters). The
// static-html adapter has no model, so this returns null and no file is emitted.
export function buildPerSlideProjections(model, deckSlug) {
  const slides = model?.slides;
  if (!Array.isArray(slides) || slides.length === 0) return null;
  const stampedIds = model.stampedSlideIds instanceof Set ? model.stampedSlideIds : null;
  // Per-slide compiler warnings. Most engine warnings encode the slide they belong to as the
  // SECOND colon-segment (`iconlist-no-icons:<slide-id>`, `icon-semantic-needed:<slide-id>:<item>`,
  // `missing-source-ref:<slide-id>`). Index them by that id so each row carries only its own.
  const warningsBySlide = new Map();
  for (const w of (Array.isArray(model.warnings) ? model.warnings : [])) {
    const slideId = String(w).split(":")[1];
    if (!slideId) continue;
    if (!warningsBySlide.has(slideId)) warningsBySlide.set(slideId, []);
    warningsBySlide.get(slideId).push(w);
  }
  // A carousel's cards that are beats of their own (15-sequencer: heading-authored cards, a leading
  // picture after the first) carry their own ids: the presenter's address and the recorder's slide
  // changes name the card, not the slide it is drawn on. Listed on the slide's row so a Run's marks
  // can be read back to the slide (video chapters).
  const cardsBySlide = new Map();
  for (const beat of (Array.isArray(model.beats) ? model.beats : [])) {
    const parent = beat?.context?.container === "carousel" ? beat.context.sectionId : "";
    if (!parent || !beat.slideId || beat.slideId === parent) continue;
    if (!cardsBySlide.has(parent)) cardsBySlide.set(parent, []);
    cardsBySlide.get(parent).push(beat.slideId);
  }
  const palette = model.palette || "";
  const accents = slideAccentsBySection(slides, palette);
  return slides.map((slide, index) => {
    const blocks = Array.isArray(slide.blocks) ? slide.blocks : [];
    // Slides modelled with rich blocks use blockText; html-only slides (source-project
    // adapter) fall back to their rendered html stripped to text.
    const slideText = blocks.length
      ? blocks.map(blockText).filter(Boolean).join("\n")
      : stripInlineMarkdown(String(slide.html || slide.message || "").replace(/<[^>]+>/g, " "));
    const normalized = normalizeProjectionText([slide.title, slideText].filter(Boolean).join("\n"));
    const contentHash = `sha256-${sha256Hex(normalized)}`;
    // render_hash: a hash of the whole rendered slide MODEL (layout + transformed blocks +
    // attrs), not just its text. content_hash is slide IDENTITY for the Library and must stay
    // stable across a layout change; render_hash is the PICTURE identity. TalkWeaver keys its
    // thumbnail cache on this -- keying on content_hash made a layout/trigger edit a cache hit,
    // so the preview kept the stale render. We hash the MODEL (its blocks already carry layout
    // transforms and consumed triggers like liststyle=numbers, which no longer appear in
    // slide.attrs). id, sourceMarkdown (and a folded slide's scriptSourceMarkdown) and notes are
    // excluded: they change source/identity, not the picture.
    // `tags` is excluded alongside id/source/notes: a tag is curated METADATA on the Trigger
    // line (ADR-0037), never part of the rendered picture — hashing it would invalidate the
    // thumbnail cache on every tagging gesture.
    const renderHash = model.pictureKeys?.[index] ?? pictureKeyForSlide(slide);
    // slide_id: the modelled id is what a future {#id} write-back will stamp. Until the
    // outline carries an explicit {#id} (slide.attrs.id / a stamped registry), the id is
    // DERIVED — flagged id_source:"auto". We keep the human-readable derived id (the auto
    // slug) AND a stable content-addressed fallback so two slides that ever collide on slug
    // still differ. P3 indexes by slide_id; the write-back step flips id_source to "stamped".
    const idStamped = Boolean(stampedIds?.has(slide.id) || slide.idStamped);
    const slideId = slide.id || `${deckSlug}-slide-${index + 1}`;
    const triggers = slide.attrs && typeof slide.attrs === "object" ? { ...slide.attrs } : {};
    const automaticStyle = blocks.map(block => automaticListStyle(slide, block)).find(Boolean);
    const hasPinnedIcons = blocks.some(block => block?.type === "feature-list" && block.iconOverrides?.some(Boolean));
    const wordCount = normalizeProjectionText(slideText).split(/\s+/).filter(Boolean).length;
    return {
      slide_id: slideId,
      id_source: idStamped ? "stamped" : "auto",
      // When derived, P3 should index by this content-addressed key (stable across renames);
      // the write-back step replaces slide_id with the stamped value and drops this hint.
      derived_id_basis: idStamped ? null : `${deckSlug}:${contentHash}`,
      deck_slug: deckSlug,
      order: index,
      section: slide.section || "",
      subsection: slide.subsection || "",
      role: slide.role || "content",
      layout: slide.layout || "",
      ...(automaticStyle ? { automatic_list_style: automaticStyle,
        automatic_list_variant: model.automaticListVariants?.[index] } : {}),
      ...(hasPinnedIcons ? { has_pinned_point_icons: true } : {}),
      nav_title: slide.navTitle || slide.title || "",
      title: slide.title || "",
      text_excerpt: shortExcerpt(slideText, 240),
      word_count: wordCount,
      bullet_count: (slide.blocks || []).reduce((sum, b) => sum + ((b?.type === "list" || b?.type === "feature-list") ? flattenListItems(b).length : 0), 0),
      image_count: countBlocks(slide, (b) => b?.type === "image") + (slide.blocks || []).reduce((sum, b) => sum + (b?.type === "image-row" ? (b.images || []).length : 0), 0),
      embed_count: countBlocks(slide, (b) => b?.type === "embed" || b?.type === "video"),
      has_design_content: slide.designContent ?? hasDesignContent(blocks),
      has_quote: blocks.some((b) => b?.type === "quote"),
      has_table: blocks.some((b) => b?.type === "table"),
      has_code: blocks.some((b) => b?.type === "code"),
      // The slide's VERBATIM outline markdown — the unit of reuse (Copy slide source, [use:]
      // materialisation). Empty for auto-generated slides (deck title, section dividers).
      widget_titles: widgetTitles(slide.blocks),
      source_markdown: slide.sourceMarkdown || "",
      // 1-based source line of this slide's heading (null for synthesized cover/closing slides) —
      // lets the app map the editor cursor ↔ strip directly, with no heading-walk drift.
      source_line: typeof slide.sourceLine === "number" ? slide.sourceLine : null,
      triggers,
      ...(slide.mode === "reveal" && !slide.noStep ? { reveal_enabled: true } : {}),
      // Curated slide tags (ADR-0037): the Trigger line's `tags=` token, lowercase-kebab
      // normalised, deduped; [] when absent. Search/vocabulary aggregation reads THIS field.
      tags: parseTagsValue(typeof triggers.tags === "string" ? triggers.tags : ""),
      content_hash: contentHash,
      render_hash: renderHash,
      ...(model.thumbnailHashes?.[index] ? { thumbnail_hash: model.thumbnailHashes[index] } : {}),
      // ADR-0028 §10: the compiled title regime ("left" | "top" | "hidden" | ""); absent on rows
      // compiled before it existed, which callers must read as "not known".
      ...(Array.isArray(model.titleLayouts) && index < model.titleLayouts.length ? { title_layout: model.titleLayouts[index] } : {}),
      elements: buildSlideElements(slide),
      // Where each image of this slide lands (full screen, beside text, in a row, ...) in outline
      // order — the compiler's own decision, read by the editor's image preview label.
      image_placements: imagePlacementsForSlide(slide),
      ...(blocks.some(block => block?.type === "chart" || block?.type === "mindmap")
        ? { object_paint: slideObjectPaint(slide, palette, accents) } : {}),
      ...(cardsBySlide.has(slideId) ? { carousel_cards: cardsBySlide.get(slideId) } : {}),
      warnings: warningsBySlide.get(slideId) || []
    };
  });
}
