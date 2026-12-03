import { tableStyle } from "./table-markup.mjs";
import { readVideoMarker } from "./video-markers.mjs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { inlineWidgetDependencies, WIDGET_MAX_BYTES } from "./widget-dependencies.mjs";
import { args, slugify, parseGridDims, escapeHtml } from "./01-cli-utils.mjs";
import { titleRegimeForLayout, parseHeadingAttrs, parseTriggerLine, resolveAuthoredMode, parseCountdownDuration, timelineBlockFieldsFromStops, renderInline, accentForSectionName, accentForDeckColour, backgroundTintForName, resolveClaimStyle, CLAIM_STYLES, DECK_ACCENT_NAMES, VALID_SPLITS, deckLookForPalette, lookPaletteFor, sectionAccentMapForPalette } from "./02-triggers-layout.mjs";
import { lexMarkdownBlocks, takeParagraphIcon } from "./03-markdown-lexer.mjs";
import { chartObjectTokenAt, parseMarkdownFenceOpeningLine, isMarkdownFenceClosingLine } from "./03-object-token.mjs";
import { extractTitle, updateDeckTitle } from "./04-html-extraction.mjs";
import { collectIconGapTerms, collectSemanticIconNeeds, collectIconSuggestions, collectIconlistNoIcons, titleIconOfNode } from "./05-icons.mjs";
import { mapBlocksToLayout } from "./06-block-renderers.mjs";
import { collectVsRowsWithoutIcon } from "./vs-panels.mjs";
import { buildDeckHtmlFromModel, adaptCanonicalPptJson, adaptLearnWeaverExport } from "./07-assembly.mjs";
import { annotateQuoteLayout, quoteSplitCountForBlocks, splitQuoteSlideBlocks } from "./quote-layout.mjs";
import { quoteFormIsSet } from "./quote-forms.mjs";
import { annotateQuoteSlide, slideReader } from "./slide-quote-reading.mjs";
import { checkContentLines } from "./slide-containers.mjs";
import { outlineFrontmatterMeta, slideAttrsFromNode } from "./slide-attrs.mjs";
import { timelineContinuationParts } from "./timeline-layout.mjs";
import { annotateCodeLayout } from "./code-layout.mjs";
import { annotateSimulationLayout, simulationMode, simulationLayoutForFence } from "./simulation-layout.mjs";
import { annotateTextLayout } from "./text-layout.mjs";
import { hasExplicitFrameImage, hasExplicitFrameTitle, resolveSlideFrame, FRAME_BUILTINS } from "./11-frame.mjs";
import { parseSimpleYaml } from "./simple-yaml.mjs";
import { followsSectionCard, PLAIN_TITLE_LOOKS, resolveTitleLook, sectionStrip, TITLE_LOOKS, TITLE_LOOK_TONES } from "./title-look.mjs";
import { resolveScreenshotStyle, SCREENSHOT_STYLES } from "./screenshot-row.mjs";
import { resolveShotList, SHOT_LIST_ARRANGEMENTS } from "./slot-composition.mjs";
import { posterBlockFor, posterAccentFor, applyAuthoredPosters, TITLE_STYLES } from "./title-poster.mjs";
import { parseOutlineTree, classifyContentLines } from "./14-outline-tree.mjs";
import { audienceSourceLines } from "./slide-script.mjs";
import { readDeckFlag, deckFlagOn, readDeckChoice, readDeckMinutes, DECK_PALETTES, DECK_FONTS, DECK_LOGO_COLOURS, modelPaletteFor } from "./deck-settings.mjs";
import { sequence } from "./15-sequencer.mjs";
import { resolveNarrowColumns } from "./narrow-columns.mjs";
import { resolveImageSteps } from "./image-steps.mjs";
import { resolveEmphasisSteps } from "./emphasis-steps.mjs";
import { resolvePlayOnNext } from "./media-steps.mjs";
import { pollDirectivesFor, rebasePollDefinition } from "./poll-authoring.mjs";
import { preworkFeedsFromTree, preworkFindings, preworkFromTree, preworkRetiredFinding, takeRightMarkers } from "./prework.mjs";
import { readReactionsValue, reactionWarnings } from "./reaction-sets.mjs";
import { placeRunExtraNodes, runCompileOption, settleRunExtraTail } from "./run-extras.mjs";
import { SECTION_ONLY_TRIGGER_KEYS } from "../triggers.mjs";
import { readSectionColours, resolveSectionLeads, sectionLeadName } from "./section-leads.mjs";
import { resolveStatementOptions } from "./statement-options.mjs";
import { LIST_STYLES, cardsLayoutDecision, deckTriggerDefaultsFrom, foldChildLayoutNodes, impliedListStyle, nodeContentLinesAndAttrs, sectionDividerDecision, slideLayoutPlan } from "./authored-layout.mjs";
import { hasDesignContent, pictureKeyForSlide } from "./10-projections.mjs";
import { checkPublicationFiles } from './publication-files.mjs';
import { createAssetContainment, remoteReferenceUrl } from "./asset-containment.mjs";
import { referenceFileName, shownReference } from "./shown-reference.mjs";
import { withEmbedLead, embedPageTitle } from "./embed-frame.mjs";
import { blankHtmlCommentsKeepingCaptureMarkers } from "./live-page-capture-markup.mjs";
import { LIVE_PAGE_CAPTURES_DIR, MAX_CAPTURE_ENTRY_BYTES, MAX_CAPTURES_TOTAL, earlierCapturesFor, galleryFromEntries, isCaptureEntryName, isCaptureImagePath, parseCaptureEntry } from "./live-page-captures.mjs";

// =============================================================================
// 8. Source adapters — outline v2/v1, JSON, static HTML -> model; prepareSource dispatches
// =============================================================================

// The slide reader over the compiler's lexer (slide-quote-reading.mjs, which the app's check before a quote write
// runs too): the slide's poll, and one outline-tree node read up to its mapped blocks.
const { probeNodeSlide, readSlidePoll } = slideReader(lexMarkdownBlocks);

// The section-divider default (`sectionDividerDecision`), the layout inference and the child-fold decision
// live in authored-layout.mjs: pure, so the editor asks the very functions the compiler runs.
// slide-quote-reading.mjs and slide-containers.mjs hold the same decisions for the app's check before a
// quote write (same rules, the address under a quotation included: authored-layout.mjs inferSlideLayout).
export { sectionDividerDecision };

// `stripParagraphIcons` (plain view ticket 07): the legacy v1 adapter renders a slide body through
// this function, not through the block renderers, so it draws no paragraph icon. It still removes
// a paragraph's trailing `{icon=NAME}` (the lexer's own reading, takeParagraphIcon), so the token
// is never printed on a slide or a handout. Notes are rendered as written.
function markdownLinesToHtml(lines, { stripParagraphIcons = false } = {}) {
  const html = [];
  let paragraph = [];
  let list = [];
  // Notes are Markdown too: render inline emphasis / code / links (renderInline escapes first,
  // so these are safe and not double-escaped).
  function flushParagraph() {
    if (paragraph.length) {
      const text = stripParagraphIcons ? takeParagraphIcon(paragraph.join(" ")).text : paragraph.join(" ");
      if (text) html.push(`<p>${renderInline(text)}</p>`);
      paragraph = [];
    }
  }
  function flushList() {
    if (list.length) {
      html.push(`<ul>${list.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
      list = [];
    }
  }
  let fenceLines = null; // non-null while inside a code fence — lines collected verbatim
  let fenceMark = "";    // the opening backtick run; a closing fence must be ≥ this length
  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMatch = trimmed.match(/^(`{3,})(.*)$/);
    // Fenced code (```/```lang, length-aware so a 4-backtick wrapper survives inner ``` fences):
    // collect raw lines and emit a <pre><code> verbatim. Lets notes show literal Markdown (e.g.
    // the slide's own source) instead of re-rendering it.
    if (fenceLines === null && fenceMatch) {
      flushParagraph(); flushList(); fenceLines = []; fenceMark = fenceMatch[1]; continue;
    }
    if (fenceLines !== null) {
      if (fenceMatch && fenceMatch[2].trim() === "" && fenceMatch[1].length >= fenceMark.length) {
        html.push(`<pre><code>${escapeHtml(fenceLines.join("\n"))}</code></pre>`); fenceLines = null; fenceMark = "";
      } else {
        fenceLines.push(line);
      }
      continue;
    }
    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)/);
    if (headingMatch) {
      flushParagraph();
      flushList();
      const level = headingMatch[1].length;
      html.push(`<h${level}>${escapeHtml(headingMatch[2])}</h${level}>`);
      continue;
    }
    const listMatch = trimmed.match(/^[-*]\s+(.+)/);
    if (listMatch) {
      flushParagraph();
      list.push(listMatch[1]);
    } else {
      flushList();
      paragraph.push(trimmed);
    }
  }
  if (fenceLines !== null) html.push(`<pre><code>${escapeHtml(fenceLines.join("\n"))}</code></pre>`);
  flushParagraph();
  flushList();
  return html.join("\n") || "<p></p>";
}

function parseMarkdownSource(markdown) {
  let frontmatter = {};
  let body = markdown;
  if (markdown.startsWith("---")) {
    const end = markdown.indexOf("\n---", 3);
    if (end >= 0) {
      frontmatter = parseSimpleYaml(markdown.slice(3, end).trim());
      body = markdown.slice(end + 4).replace(/^\r?\n/, "");
    }
  }
  const bodyLines = [];
  const notesLines = [];
  let inNotes = false;
  for (const line of body.split(/\r?\n/)) {
    if (line.trim().toLowerCase() === ":::notes") {
      inNotes = true;
      continue;
    }
    if (line.trim() === ":::" && inNotes) {
      inNotes = false;
      continue;
    }
    if (inNotes) notesLines.push(line);
    else bodyLines.push(line);
  }
  const heading = bodyLines.find((line) => line.match(/^#\s+/))?.replace(/^#\s+/, "").trim() || "";
  return {
    frontmatter,
    title: frontmatter.title || heading,
    html: markdownLinesToHtml(bodyLines),
    notes: markdownLinesToHtml(notesLines)
  };
}

const slideRoles = new Set(["opening", "ending", "section-title", "subsection-title", "content", "linking"]);

function defaultReuseForRole(role) {
  if (role === "content") return { importance: "core", reusable: true };
  if (role === "linking") return { importance: "contextual", reusable: false };
  return { importance: "structural", reusable: false };
}

function normalizeRole(role, warnings, slideId) {
  const normalized = role || "content";
  if (slideRoles.has(normalized)) return normalized;
  warnings.push(`invalid-slide-role:${slideId}:${normalized}`);
  return "content";
}

// A source PROJECT (a folder with `presentation.structure.json` naming one Markdown file per slide)
// reads files its structure names, so it is under the same rule as media (ADR-0036): the structure
// file and every slide source must really be inside the allowed roots (the project folder when the
// caller gives none). A slide source outside them is left out with `asset-outside-vault`.
async function adaptSourceProject(projectDir, explicitTitle, containment = createAssetContainment([resolve(projectDir)])) {
  const structurePath = join(resolve(projectDir), "presentation.structure.json");
  const structureFile = await containment.file(structurePath);
  if (!structureFile.ok) throw new Error("presentation.structure.json was not found in the source folder");
  const structureText = await readFile(structureFile.path, "utf8");
  const structure = JSON.parse(structureText);
  const warnings = [];
  const slides = [];
  for (const [index, entry] of (structure.slides || []).entries()) {
    const rawId = entry.id || `slide-${index + 1}`;
    const sourceRef = entry.source || "";
    let parsed = { frontmatter: {}, title: "", html: "", notes: "" };
    if (sourceRef) {
      const sourceFile = await containment.file(resolve(projectDir, String(sourceRef)));
      if (sourceFile.ok) parsed = parseMarkdownSource(await readFile(sourceFile.path, "utf8"));
      else if (sourceFile.reason === "outside") warnings.push(`asset-outside-vault:${rawId}:${containment.label(sourceRef)}`);
      else throw new Error(`Slide source not found: ${sourceRef}`);
    }
    const frontmatter = parsed.frontmatter || {};
    const role = normalizeRole(entry.role || frontmatter.role, warnings, rawId);
    if (!sourceRef && role !== "linking") warnings.push(`missing-source-ref:${rawId}`);
    const id = entry.id || frontmatter.id || rawId;
    const message = entry.message || frontmatter.message || "";
    const preparesFor = entry.prepares_for || entry.preparesFor || frontmatter.prepares_for || frontmatter.preparesFor || "";
    if (role === "linking" && !preparesFor) warnings.push(`linking-slide-missing-target:${id}`);
    const reuse = entry.reuse || frontmatter.reuse || defaultReuseForRole(role);
    slides.push({
      id,
      section: entry.section || frontmatter.section || "",
      subsection: entry.subsection || frontmatter.subsection || "",
      role,
      navTitle: entry.navTitle || entry.nav_title || frontmatter.navTitle || frontmatter.nav_title || parsed.title || message || id,
      title: entry.title || frontmatter.title || parsed.title || message || id,
      layout: entry.layout || frontmatter.layout || role,
      html: parsed.html || (message ? `<p>${escapeHtml(message)}</p>` : ""),
      message,
      prepares_for: preparesFor,
      reuse,
      notes: entry.notes || frontmatter.notes || parsed.notes || ""
    });
  }
  return {
    title: explicitTitle || structure.title || basename(projectDir),
    sourceType: "source-project",
    adapter: "source-project-v1",
    contentSchemaVersion: structure.schema_version ? `source-project-${structure.schema_version}` : "source-project-v1",
    sourceRef: "source/presentation.structure.json",
    sourceLabel: "presentation.structure.json",
    sourceHashInput: structureText,
    sourceCopyFrom: projectDir,
    sourceModel: {
      structure_ref: "source/presentation.structure.json",
      section_count: Array.isArray(structure.sections) ? structure.sections.length : 0,
      subsection_count: Array.isArray(structure.sections) ? structure.sections.reduce((count, section) => count + (Array.isArray(section.subsections) ? section.subsections.length : 0), 0) : 0,
      slide_count: slides.length,
      roles: Object.fromEntries([...slideRoles].map((roleName) => [roleName, slides.filter((slide) => slide.role === roleName).length])),
      reuse: slides.reduce((summary, slide) => {
        const importance = slide.reuse?.importance || defaultReuseForRole(slide.role).importance;
        summary[importance] = (summary[importance] || 0) + 1;
        return summary;
      }, {})
    },
    warnings,
    slides
  };
}

function adaptMarkdownOutline(markdown, fallbackTitle) {
  const lines = markdown.split(/\r?\n/);
  let title = fallbackTitle;
  let section = "";
  let current = null;
  let inNotes = false;
  const slides = [];
  function flush() {
    if (!current) return;
    slides.push({
      id: current.id,
      section: current.section,
      title: current.title,
      navTitle: current.title,
      html: markdownLinesToHtml(current.body, { stripParagraphIcons: true }),
      designContent: hasDesignContent(lexMarkdownBlocks(current.body)),
      notes: markdownLinesToHtml(current.notes)
    });
  }
  for (const line of lines) {
    const titleMatch = line.match(/^#\s+(.+)/);
    const sectionMatch = line.match(/^##\s+(.+)/);
    const slideMatch = line.match(/^###\s+(.+)/);
    if (titleMatch && !line.startsWith("##")) {
      title = titleMatch[1].trim();
      continue;
    }
    if (sectionMatch && !line.startsWith("###")) {
      flush();
      current = null;
      section = sectionMatch[1].trim();
      inNotes = false;
      continue;
    }
    if (slideMatch) {
      flush();
      const slideTitle = slideMatch[1].trim();
      current = { id: slugify(slideTitle) || `slide-${slides.length + 1}`, section, title: slideTitle, body: [], notes: [] };
      inNotes = false;
      continue;
    }
    if (!current) continue;
    if (line.trim().toLowerCase() === ":::notes") {
      inNotes = true;
      continue;
    }
    if (line.trim() === ":::" && inNotes) {
      inNotes = false;
      continue;
    }
    if (inNotes) current.notes.push(line);
    else current.body.push(line);
  }
  flush();
  return {
    title,
    sourceType: "markdown-outline",
    adapter: "markdown-outline-v1",
    contentSchemaVersion: null,
    warnings: [],
    slides
  };
}

// === Deck license (2026-06-13) ===
// Frontmatter → a license object for the footer popup, or null. Common Creative Commons codes
// expand to a friendly name + canonical URL; anything else is kept verbatim (with an optional
// explicit `license-url`). `credits` / `attribution` (string or list) carry icon/asset notices;
// `license-note` is free text. No dedicated slide — this rides the deck chrome.
const CC_VARIANTS = {
  "by": "BY", "by-sa": "BY-SA", "by-nc": "BY-NC", "by-nd": "BY-ND",
  "by-nc-sa": "BY-NC-SA", "by-nc-nd": "BY-NC-ND",
};
export function parseLicense(meta) {
  if (!meta || typeof meta !== "object") return null;
  const raw = meta.license != null ? String(meta.license).trim() : "";
  const explicitUrl = meta["license-url"] || meta.licenseUrl || "";
  const note = meta["license-note"] || meta.licenseNote || "";
  // Credits accept several shapes (the minimal frontmatter parser yields a MAP for a nested
  // block, since it has no block-sequence support): a string, an array of strings, or a
  // {label: detail} map → each becomes a "label: detail" line.
  const entryToLine = (k, v) => (v == null || v === "" ? String(k) : `${k}: ${v}`);
  const coerceCredits = (c) => {
    if (c == null) return [];
    if (typeof c === "string") return c.trim() ? [c.trim()] : [];
    if (Array.isArray(c)) return c.map((it) => (it && typeof it === "object" && !Array.isArray(it)
      ? Object.entries(it).map(([k, v]) => entryToLine(k, v)).join(", ")
      : String(it).trim())).filter(Boolean);
    if (typeof c === "object") return Object.entries(c).map(([k, v]) => entryToLine(k, v)).filter(Boolean);
    return [];
  };
  let credits = coerceCredits(meta.credits ?? meta.attribution ?? meta["icon-credits"] ?? null);
  credits = credits.length ? credits : null;
  if (!raw && !credits && !note) return null;

  let name = raw, url = explicitUrl;
  if (raw) {
    // Normalise "CC-BY-4.0", "CC BY 4.0", "cc by sa", "by-nc" → variant + version.
    const cleaned = raw.toLowerCase().replace(/^cc[\s-]*/, "").replace(/\s+/g, "-");
    const versionMatch = cleaned.match(/-?(\d(?:\.\d)?)$/);
    const version = versionMatch ? versionMatch[1] : "4.0";
    const variantKey = cleaned.replace(/-?\d(?:\.\d)?$/, "");
    if (variantKey === "0" || /^(cc0|zero|publicdomain)$/.test(variantKey) || /^cc0/.test(raw.toLowerCase())) {
      name = "CC0 1.0"; url = url || "https://creativecommons.org/publicdomain/zero/1.0/";
    } else if (CC_VARIANTS[variantKey]) {
      name = `CC ${CC_VARIANTS[variantKey]} ${version}`;
      url = url || `https://creativecommons.org/licenses/${variantKey}/${version}/`;
    } // else: unknown — keep `raw` as the name, use explicitUrl if any.
  }
  return { name: name || null, url: url || "", credits, note: note ? String(note).trim() : "" };
}

// Render the license popup body (shared by the full deck — 07-assembly — and the share export —
// 09-output-builders). Escapes all text; the licence name links to its URL when known.
export function renderLicenseBody(license) {
  if (!license) return "";
  const esc = escapeHtml;
  const parts = ["<h3>License</h3>"];
  if (license.name) {
    // The licence link is a web address or it is not a link (a `license-url:` is talk content).
    const licenseUrl = remoteReferenceUrl(license.url);
    parts.push(licenseUrl
      ? `<p class="license-name"><a href="${esc(licenseUrl)}" target="_blank" rel="noopener noreferrer">${esc(license.name)}</a></p>`
      : `<p class="license-name">${esc(license.name)}</p>`);
  }
  if (license.note) parts.push(`<p class="license-note">${esc(license.note)}</p>`);
  if (Array.isArray(license.credits) && license.credits.length) {
    parts.push(`<h4>Credits</h4><ul class="license-credits">${license.credits.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`);
  }
  return parts.join("");
}

// `run` (optional, work-files ticket 25): { id, slideIds, extraSlides } of the Run this compile is for, as
// run-extras.mjs runCompileOption checked it; its extra slides are made from the Run record and placed in the
// tree below. The outline text is the talk's own either way.
export function adaptMarkdownOutlineV2(markdown, fallbackTitle, defaults, run = null) {
  let body = markdown;
  let meta = {};
  if (markdown.startsWith("---")) {
    const end = markdown.indexOf("\n---", 3);
    if (end >= 0) {
      meta = outlineFrontmatterMeta(markdown);
      // Blank the frontmatter IN PLACE (keep its newlines) instead of removing it, so a body line
      // index equals the real source line number — the per-slide sourceLine must point at the true
      // outline line for the editor↔strip sync (no drift).
      const fmEnd = end + 4;
      body = markdown.slice(0, fmEnd).replace(/[^\n]/g, "") + markdown.slice(fmEnd);
    }
  }
  // Strip HTML comment blocks (`<!-- … -->`) so authors can leave notes/provenance/TODOs without
  // them rendering. Blank the content but PRESERVE newlines (so line numbers stay source-accurate).
  // A commented-out `## …`/`### …` heading is still ignored (its text is blanked). Shared helper:
  // the slide-script and Links readers of a slide's raw source blank comments the same way.
  // The one exception: the saved-views marker line (live-page-capture-markup.mjs), kept for the lexer.
  body = blankHtmlCommentsKeepingCaptureMarkers(body);
  const rawSourceLines = String(markdown ?? "").split(/\r?\n/);
  const tree = parseOutlineTree(body);
  const warnings = [...(tree.warnings || [])];
  const root = tree.root;
  const sections = [];
  const slides = [];
  // hide_email (2026-06-22): strip the contact email out of the author byline so the title and
  // thank-you slides show just the name — no obfuscation, no "hidden"/placeholder text. The email
  // commonly lives inside the author string, e.g. `Dominik Lukeš (name@host)`; remove it and any
  // surrounding ()/<> and tidy the whitespace. Frontmatter `hide_email: true` (or `hide-email`).
  const hideEmailFlag = readDeckFlag(meta.hide_email ?? meta["hide-email"]);
  if (hideEmailFlag.state === "unreadable") warnings.push(`deck-flag-unknown:hide_email:${hideEmailFlag.raw}`);
  // ADR-0033 §5: the deck-wide narrow-columns setting is read once, so an unreadable value says so.
  const narrowColumnsFlag = readDeckFlag(meta.narrow_columns ?? meta["narrow-columns"]);
  if (narrowColumnsFlag.state === "unreadable") warnings.push(`deck-flag-unknown:narrow_columns:${narrowColumnsFlag.raw}`);
  // 0.38 ticket 03 (ADR-0034): "Step through images" is read per slide (resolveImageSteps); the
  // deck-wide value is checked once here so an unreadable one says so.
  const imageStepsFlag = readDeckFlag(meta.image_steps ?? meta["image-steps"]);
  if (imageStepsFlag.state === "unreadable") warnings.push(`deck-flag-unknown:image_steps:${imageStepsFlag.raw}`);
  // Handout page fix round (2026-10-09): `live_look_ahead: false` keeps people following a live talk on the
  // handout page from stepping past the speaker's slide. On unless the talk turns it off.
  const liveLookAheadFlag = readDeckFlag(meta.live_look_ahead ?? meta["live-look-ahead"]);
  if (liveLookAheadFlag.state === "unreadable") warnings.push(`deck-flag-unknown:live_look_ahead:${liveLookAheadFlag.raw}`);
  const liveLookAhead = liveLookAheadFlag.state !== "off";
  const hideEmail = deckFlagOn(hideEmailFlag);
  if (hideEmail && typeof meta.author === "string") {
    meta.author = meta.author
      .replace(/\s*[(<]?\s*[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\s*[)>]?/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }
  let title = meta.title || tree.meta?.title || fallbackTitle;
  // Deck-level palette ({palette:green}, 2026-06-09). Frontmatter `palette:` wins; otherwise a
  // `{palette=green}` trigger seen on ANY slide heading sets it deck-wide (it is a deck setting,
  // not a per-slide one). Only the known alternate ("green") is honoured; anything else stays
  // on the default Oxford-blue/crimson cycle. flushSlide() records the first seen value below.
  const paletteChoice = readDeckChoice(meta.palette, DECK_PALETTES);
  if (paletteChoice.state === "unknown") warnings.push(`palette-unknown:${paletteChoice.raw}`);
  let deckPalette = paletteChoice.value;
  // Section lead colours (0.44 look; section-leads.mjs): `section-colours:` rotates, lists or switches off.
  const sectionColours = readSectionColours(meta["section-colours"] ?? meta.section_colours ?? meta["section-colors"]);
  for (const name of sectionColours.unknown) warnings.push(`section-colours-unknown:${name}`);
  const sectionLeadOverrides = new Map();
  // Frame defaults (Wave 1, task 2): frontmatter `defaults:` sets deck-level frame attrs;
  // `sections:` maps section titles to per-section frame overrides. Attached to every slide.
  const deckDefaults = (meta.defaults && typeof meta.defaults === "object") ? meta.defaults : {};
  const sectionDefaultsMap = (meta.sections && typeof meta.sections === "object") ? meta.sections : {};
  const titleAliasOverridesDefaults = (s) => {
    const own = s.authoredAttrKeys || [];
    return !own.includes("title") && (
      (own.includes("titletop") && s.attrs.titletop === true) ||
      (own.includes("notitle") && s.attrs.notitle === true && s.attrs.titleDisplay !== "show") ||
      (own.includes("split") && VALID_SPLITS.has(String(s.attrs.split).trim()))
    );
  };
  const frameFor = (s) => {
    const frame = resolveSlideFrame(s.attrs || {}, sectionDefaultsMap[s.sectionTitle] || {}, deckDefaults);
    // Bare placement codes use assembly's own placement rules. Skip inherited frame placement
    // so it cannot mask them or change how the aliases work on a layout with no title default.
    if (titleAliasOverridesDefaults(s)) frame.title = FRAME_BUILTINS.title;
    return frame;
  };
  const frameTitleExplicitFor = (s) => !titleAliasOverridesDefaults(s)
    && hasExplicitFrameTitle(s.attrs, sectionDefaultsMap[s.sectionTitle] || {}, deckDefaults);

  // section_labels: default OFF (2026-06-24); opt in with `section_labels: on`. An explicit
  // {kicker=…} still shows.
  const sectionLabelFlag = readDeckFlag(meta.section_labels ?? meta["section-labels"]);
  if (sectionLabelFlag.state === "unreadable") warnings.push(`deck-flag-unknown:section_labels:${sectionLabelFlag.raw}`);
  const sectionLabels = deckFlagOn(sectionLabelFlag);
  const autoKicker = (s) => s.attrs.kicker || (sectionLabels ? s.sectionTitle || "" : "");
  // Presenter talk clock (2026-06-12): frontmatter `duration: 60min` (any countdown duration
  // form) puts a remaining-time readout next to the presenter's elapsed clock.
  let durationSeconds = 0;
  if (meta.duration != null) {
    const parsed = parseCountdownDuration(meta.duration);
    if (parsed && parsed > 0) durationSeconds = parsed;
    else warnings.push(`duration-unparsed:${meta.duration}`);
  }
  // Presenter clock amber/dark-amber thresholds (Task 3): frontmatter `warn-at:` / `urgent-at:`
  // (whole minutes before the deadline) override the Settings global default (threaded in via
  // `defaults`), which itself falls back to 5/1. urgentAt is clamped so it never exceeds warnAt.
  // Ticket 10: an unreadable threshold used to reach the deck as `data-warn-at="NaN"` — the
  // presenter clock then never turned amber and nothing said why. Each level is read on its own so
  // a bad FRONTMATTER value warns and falls back to the Settings default (then 5/1), while the
  // Settings values — which the app validates — are trusted silently.
  const readThreshold = (key, frontmatterRaw, settingsValue, houseDefault) => {
    const read = readDeckMinutes(frontmatterRaw);
    if (read.state === "number") return read.minutes;
    if (read.state === "unreadable") warnings.push(`timer-threshold-unreadable:${key}:${read.raw}`);
    const fromSettings = Number(settingsValue);
    return Number.isFinite(fromSettings) ? fromSettings : houseDefault;
  };
  const warnAtMinutes = readThreshold("warn-at", meta["warn-at"] ?? meta.warn_at, defaults?.warnAtMinutes, 5);
  const urgentAtRequested = readThreshold("urgent-at", meta["urgent-at"] ?? meta.urgent_at, defaults?.urgentAtMinutes, 1);
  // urgent-at never exceeds warn-at — but the clamp is now stated rather than applied in silence.
  if (urgentAtRequested > warnAtMinutes) warnings.push(`timer-threshold-clamped:urgent-at:${urgentAtRequested}:${warnAtMinutes}`);
  const urgentAtMinutes = Math.min(urgentAtRequested, warnAtMinutes);
  // Bundled faces extend ADR-0005's font key; typeface is its alias.
  // Absence differs from explicit Trebuchet: only absence takes Ocean's Inter default.
  if (Object.hasOwn(meta, "font") && Object.hasOwn(meta, "typeface") && String(meta.font).trim().toLowerCase() !== String(meta.typeface).trim().toLowerCase()) warnings.push("font-both-keys");
  const fontValue = meta.font ?? meta.typeface;
  const fontChoice = readDeckChoice(fontValue, DECK_FONTS, { aliases: { "trebuchet-ms": "trebuchet" } });
  if (fontChoice.state === "unknown") {
    // The frontmatter reader represents a blank value as an empty mapping.
    const blank = typeof fontValue === "object" && Object.keys(fontValue).length === 0;
    warnings.push(`font-unknown:${blank ? "(empty)" : fontChoice.raw}`);
  }
  const deckFont = fontChoice.value;
  // Deck-level logo colour (Task 9a): by default a {logolist} slide that mixes full-colour svgl
  // marks with single-colour silhouette-only marks is brought to one deck accent colour so the row
  // reads as one system (applySlideMonochrome, in 07-assembly). Frontmatter `logo-colour: brand`
  // (British; `logo-color` alias) opts out — each brand keeps its real colours where TalkWeaver has
  // them and silhouette-only marks render flat. Only the documented "brand" value switches; the key
  // absent or any other value keeps the unified default, so an existing deck renders byte-identically.
  const logoColourChoice = readDeckChoice(meta["logo-colour"] ?? meta["logo-color"], DECK_LOGO_COLOURS);
  if (logoColourChoice.state === "unknown") warnings.push(`logo-colour-unknown:${logoColourChoice.raw}`);
  const brandLogoColour = logoColourChoice.value === "brand" ? "brand" : "unified";
  // Ticket 10 — the remaining closed vocabularies are validated ONCE here, where the deck's own
  // settings are read, rather than at the point of use where a silent fallback was invisible:
  //
  //   colour / accent  → the title-poster accent (posterAccentFor / 07-assembly titleSkin)
  //   title_style      → the opening poster variant (title-poster posterVariantFor)
  //   claim_style      → the deck default claim treatment (02-triggers resolveClaimStyle)
  //
  // Each still FALLS BACK exactly as before — an unreadable deck setting must never fail a build —
  // but it now says so, so "I set it and nothing happened" has an answer in the Layout Doctor.
  const deckAccentNames = lookPaletteFor(deckPalette) ? [...sectionAccentMapForPalette(deckPalette).keys()] : DECK_ACCENT_NAMES;
  const colourChoice = readDeckChoice(meta.colour ?? meta.accent, deckAccentNames);
  if (colourChoice.state === "unknown") warnings.push(`colour-unknown:${colourChoice.raw}`);
  const titleStyleChoice = readDeckChoice(meta.title_style, TITLE_STYLES);
  if (titleStyleChoice.state === "unknown") warnings.push(`title-style-unknown:${titleStyleChoice.raw}`);
  const titleLookChoice = readDeckChoice(meta.title_look ?? meta["title-look"], [...PLAIN_TITLE_LOOKS, ...TITLE_LOOKS]);
  if (titleLookChoice.state === "unknown") warnings.push(`title-look-unknown:${titleLookChoice.raw}`);
  const titleLookToneChoice = readDeckChoice(meta.title_look_tone ?? meta["title-look-tone"], TITLE_LOOK_TONES);
  if (titleLookToneChoice.state === "unknown") warnings.push(`title-look-tone-unknown:${titleLookToneChoice.raw}`);
  const claimStyleChoice = readDeckChoice(meta.claim_style ?? meta["claim-style"], CLAIM_STYLES);
  if (claimStyleChoice.state === "unknown") warnings.push(`claim-style-unknown:${claimStyleChoice.raw}`);
  const screenshotListChoice = readDeckChoice(meta.screenshot_list ?? meta["screenshot-list"], SHOT_LIST_ARRANGEMENTS);
  if (screenshotListChoice.state === "unknown") warnings.push(`screenshot-list-unknown:${screenshotListChoice.raw}`);
  const screenshotStyleChoice = readDeckChoice(meta.screenshot_style ?? meta["screenshot-style"], SCREENSHOT_STYLES);
  if (screenshotStyleChoice.state === "unknown") warnings.push(`screenshot-style-unknown:${screenshotStyleChoice.raw}`);
  // Deck license (2026-06-13): frontmatter `license:` (+ credits/note/url) → a footer popup,
  // never a dedicated slide. parseLicense expands common CC codes to a friendly name + URL.
  // `license:` is the one closed vocabulary with no silent fallback: an unlisted name is kept
  // verbatim (with `license-url` as its link), so it is honoured rather than ignored and warns
  // about nothing.
  const license = parseLicense(meta);
  const subsections = []; // Flat record of section-like nodes below `##` {id, section, title}
  let slide = null;

  // ADR-0015 — frontmatter `triggers:` is the deck-wide DEFAULTS level: the same vocabulary
  // (bare words / key=value, space-separated, no braces needed), applied to every `###` slide
  // and overridden by anything the slide sets itself (precedence: trigger line > heading >
  // frontmatter). Per-slide-only keys make no sense deck-wide and are barred with a warning:
  // layout (and its bare-word shorthands) and id.
  // The reading itself is authored-layout.mjs deckTriggerDefaultsFrom, which the editor runs too
  // (slide-attrs.mjs deckTriggerDefaultsFromMeta is the same reading for the app's quote checks).
  const { defaults: deckTriggerDefaults, warnings: deckTriggerWarnings } = deckTriggerDefaultsFrom(meta.triggers);
  for (const w of deckTriggerWarnings) warnings.push(w);

  // ADR-0022: the automatic stepped MEDIA gallery (buildMediaGalleryCards) is REMOVED. A slide
  // with 2+ images and no ####/{carousel} is a GALLERY now — a grid on ONE slide (the normal media
  // / copy-visual layout groups consecutive images into a side-by-side .figure-row), all visible,
  // with the existing lightbox to enlarge and step through. Stepping is opt-in via #### or
  // {carousel} (the carousel path), never inferred from image count.

  // Inside a #### card, authors sometimes write a quotation as plain prose paragraphs
  // (no `>`) followed by a short attribution line — italic source + year, or a line
  // starting with an em dash. Promote that shape to a real quote block (blockquote + cite)
  // so it gets serif quote styling instead of looking like body copy. Conservative: only
  // when the card body is ENTIRELY prose paragraphs (no media/list/embed/existing quote)
  // AND the final paragraph looks like an attribution. Cards with media keep their blocks.
  const ATTRIBUTION_RE = /^[—–-]\s+\S/; // leading em/en dash + content
  function looksLikeAttribution(text) {
    if (!text) return false;
    if (ATTRIBUTION_RE.test(text)) return true;
    // Short-ish line carrying a *italic source* and a 4-digit year (e.g. "*The New York Times*, 1958").
    return text.length <= 140 && /\*[^*]+\*/.test(text) && /\b(1[89]\d\d|20\d\d)\b/.test(text);
  }
  // Type-floor rule: lists inside #### cards get the same feature-list treatment as
  // slide-level lists (style decided per list — icons/numbers/plain) instead of a tiny
  // generic <ul>. `static: true` suppresses per-item data-fragment: the CARDS are the
  // reveal steps; nested fragments would corrupt gallery stepping.
  function featurizeCardBlocks(blocks) {
    if (!Array.isArray(blocks)) return blocks;
    return blocks.map((b) => (b && b.type === "list" && Array.isArray(b.items)
      ? { ...b, type: "feature-list", static: true }
      : b));
  }

  // ADR-0021 adaptive layouts: {cards} over a FLAT top-level list (no #### cards, no media
  // gallery) becomes one card per top-level bullet — title = the item text, the item's
  // sub-bullets = that card's body. Unambiguous shape → adapt silently (the explicit path is
  // #### cards, which the picker's ⌘-Enter template inserts). Returns the card list, or null
  // when there is no usable list (let the normal flow render whatever is there).
  function cardsFromList(rawBlocks) {
    const list = rawBlocks.find((b) => b && b.type === "list" && Array.isArray(b.items) && b.items.length);
    if (!list) return null;
    const childTrees = Array.isArray(list.children) ? list.children : [];
    // Ticket 21: a per-item `{icon=…}` on the source list rides onto its card so the cards
    // Icons option resolves it through the same pipeline as an icon list.
    const overrides = Array.isArray(list.iconOverrides) ? list.iconOverrides : [];
    return list.items.map((text, i) => {
      const kids = Array.isArray(childTrees[i]) ? childTrees[i] : [];
      const blocks = kids.length
        ? featurizeCardBlocks([{
            type: "list", ordered: false,
            items: kids.map((k) => k.text),
            children: kids.map((k) => (Array.isArray(k.children) ? k.children : []))
          }])
        : [];
      return { title: text, blocks, ...(overrides[i] ? { icon: overrides[i] } : {}) };
    });
  }

  function quotifyCardBlocks(blocks) {
    if (!Array.isArray(blocks) || blocks.length < 2) return blocks;
    if (!blocks.every((b) => b && (b.type === "paragraph" || b.type === "claim"))) return blocks;
    const last = blocks[blocks.length - 1];
    if (!looksLikeAttribution(last.text)) return blocks;
    const bodyParas = blocks.slice(0, -1).map((b) => b.text).filter(Boolean);
    if (!bodyParas.length) return blocks;
    const cite = last.text.replace(/^[—–-]\s*/, "").trim();
    return [{
      type: "quote",
      text: bodyParas.join(" ").trim(),
      paragraphs: bodyParas,
      cite
    }];
  }

  // E3: a #### card whose body carries MULTIPLE quote blocks (e.g. two `>` groups from the
  // same source) becomes MULTIPLE gallery cards — one quote per card — so each quote reads
  // on its own focused card instead of stacking unevenly. Each split card keeps the original
  // card's h4 title (the cite differentiates them; no "(cont.)" suffix). Any non-quote blocks
  // that PRECEDE the first quote (a leading source/reference paragraph) ride with the first
  // quote's card; trailing non-quote blocks ride with the last. A card with 0 or 1 quotes is
  // returned unchanged as a single card. Operates after quotify so promoted prose quotes split
  // too. Returns an array of { title, blocks }.
  function splitQuoteCards(title, blocks) {
    if (!Array.isArray(blocks)) return [{ title, blocks }];
    const quoteCount = blocks.filter((b) => b && b.type === "quote").length;
    if (quoteCount < 2) return [{ title, blocks }];
    const cards = [];
    let lead = []; // non-quote blocks seen before the first quote of the current card
    let started = false;
    for (const b of blocks) {
      if (b && b.type === "quote") {
        cards.push({ title, blocks: [...lead, b] });
        lead = [];
        started = true;
      } else if (!started) {
        lead.push(b); // leading source/reference paragraph → first card
      } else {
        cards[cards.length - 1].blocks.push(b); // trailing block → last card
      }
    }
    // Defensive: a card that somehow ended with only lead blocks keeps them.
    if (lead.length && cards.length) cards[cards.length - 1].blocks.push(...lead);
    return cards;
  }

  // ADR-0022 CAROUSEL. Build one sub-slide object from a title + its raw blocks. Each sub-slide
  // runs through the SAME layout pipeline as a top-level slide (inferLayout over its own blocks,
  // then mapBlocksToLayout) so it renders FULL-BLEED via the normal renderers — NOT card-chrome.
  // The returned object is shaped for renderSlideContent in 07-assembly (title/kicker/layout/blocks
  // + the title attrs it reads). `kicker` is the parent slide's shared context (section eyebrow).
  function buildCarouselSubSlide(title, rawSubBlocks, kicker, cardOptions = {}) {
    const probe = { attrs: {}, lines: [], cards: [] };
    // inferLayout reads s.lines (it re-lexes) and s.cards — give it pre-lexed blocks via a shim:
    // we lex once here and let inferLayout see the same blocks by stashing them on `lines` is not
    // possible, so instead derive the layout from the blocks directly using the same rules.
    const subLayout = inferLayoutFromBlocks(rawSubBlocks);
    const mapped = mapBlocksToLayout(subLayout, rawSubBlocks);
    const hasMedia = rawSubBlocks.some(block => block && ["image", "video", "embed", "qr", "media-row", "image-row"].includes(block.type));
    return {
      title: title || "",
      kicker: kicker || "",
      layout: subLayout,
      blocks: mapped,
      // A sub-slide draws its own visible title by default (full slide behaviour). Quote/statement
      // layouts keep their own title defaults via renderSlideContent (quote = nav-only).
      titleMode: cardOptions.titleDisplay || "",
      noTitle: hasMedia && cardOptions.noTitle === true,
      ...(hasMedia && cardOptions.mediaTitle === "overlay" ? { mediaTitle: "overlay" } : {}),
      colsCount: "",
      split: "",
      titleTop: false,
      timelineHorizontal: false,
      titleStyle: "",
      notes: ""
    };
  }

  // Layout inference over an already-lexed block list (the carousel sub-slide path). Mirrors the
  // media/text branch of inferLayout WITHOUT the trigger-attr shortcuts (a sub-slide has no heading
  // attrs of its own) and without the cards branch (no nested carousels).
  function inferLayoutFromBlocks(blocks) {
    const hasMedia = blocks.some((b) => ["image", "embed", "video"].includes(b.type));
    const hasList = blocks.some((b) => b.type === "list" || b.type === "feature-list");
    // ADR-0023 §4: a claim is a wholly bold PARAGRAPH — it occupies the same slot, so layout
    // inference must not see a slide differently because its prose happens to be a claim.
    const hasParagraph = blocks.some((b) => b.type === "paragraph" || b.type === "claim");
    const hasQuote = blocks.some((b) => b.type === "quote");
    const hasText = hasList || hasParagraph || hasQuote;
    const codeBlock = blocks.find((b) => b.type === "code");
    if (codeBlock && !hasMedia) return simulationLayoutForFence(codeBlock.lang) || (codeBlock.lang === "trace" ? "trace" : "code");
    if (blocks.some((b) => b.type === "timeline")) {
      const hasComment = (hasParagraph || hasQuote) && !hasMedia && !hasList;
      return hasComment ? "timeline-visual" : "timeline";
    }
    if (hasMedia && hasList && !hasParagraph && !hasQuote) return "list-visual";
    if (hasMedia && (hasText || blocks.some((b) => b.type === "table"))) return "copy-visual";
    if (hasMedia) return "media";
    // A practice quotation (ticket 05: a `>` line carrying a key cap) is an instruction on an
    // ordinary slide, never a quote-only slide: its title stays and it is not split.
    if (hasQuote && !hasList && !hasParagraph
        && blocks.some((b) => b.type === "quote" && !b.practice)
        && !blocks.some((b) => ["timeline", "table", "code"].includes(b.type))) {
      return "quote";
    }
    const hasStructural = blocks.some((b) => ["list", "feature-list", "timeline", "table", "quote"].includes(b.type));
    if (hasParagraph && !hasStructural) return "statement";
    // Carousel children have no trigger surface of their own at this seam: an empty block list
    // means their heading is the statement, matching top-level bare-heading inference.
    if (blocks.length === 0) return "statement";
    return "list";
  }

  // ADR-0022 {carousel}: split a slide's TOP-LEVEL blocks into one sub-slide per block (each
  // top-level image/paragraph/quote/list/embed/video becomes its own full-bleed sub-slide). Nested
  // bullets stay as children of their list block (no sub-sub-slides). A leading prose paragraph
  // that precedes a media block rides WITH that media block's sub-slide (spoken context arrives
  // with the figure), mirroring the old media-gallery grouping. Returns sub-slide objects.
  function carouselSubSlidesFromBlocks(rawBlocks, kicker) {
    const subs = [];
    let pending = [];
    const MEDIA = new Set(["image", "embed", "video"]);
    for (const b of rawBlocks) {
      if (MEDIA.has(b.type)) {
        subs.push(buildCarouselSubSlide("", featurizeCardBlocks([...pending, b]), kicker));
        pending = [];
      } else {
        // Flush any pending non-media block as its own sub-slide, then start collecting again.
        // We only buffer a SINGLE leading text block ahead of a media block; standalone text
        // blocks each become their own sub-slide.
        if (pending.length) {
          for (const p of pending) subs.push(buildCarouselSubSlide("", featurizeCardBlocks([p]), kicker));
          pending = [];
        }
        pending.push(b);
      }
    }
    for (const p of pending) subs.push(buildCarouselSubSlide("", featurizeCardBlocks([p]), kicker));
    return subs;
  }

  function flushSlide() {
    if (!slide) return;
    const baseId = slide.attrs.id || slide.id;
    // Ticket 08 (ADR-0032 amendment point 5): a quick check's right option ends with `{right}`.
    // Only the presenter may know it: the marker leaves the slide's content (the poll's options,
    // the rendered list) and the text the phone reads, before anything else reads either.
    let checkScriptSource = null;
    if (slide.attrs.check === true) {
      slide.lines = checkContentLines(slide.attrs, slide.lines);
      const scriptLines = Array.isArray(slide.scriptSourceLines) ? slide.scriptSourceLines : slide.sourceLines;
      if (Array.isArray(scriptLines)) checkScriptSource = takeRightMarkers(scriptLines, { throughHeadings: true }).lines.join("\n").trimEnd();
      // Fix round S2: the slide's own source leaves the compiler without the marker too, so no
      // output tree (projection rows, search, the Library) carries the right answer.
      if (Array.isArray(slide.sourceLines)) slide.sourceLines = takeRightMarkers(slide.sourceLines, { throughHeadings: true }).lines;
    }
    // The slide's poll, and its lines without the poll's directive lines: by the function the app reads a slide with too.
    const pollRead = readSlidePoll(slide, baseId, warnings);
    const authoredPoll = pollRead.poll;
    slide.lines = pollRead.lines;
    // Ticket 04: the slide's own reactions ({reactions=…}); absent is the standard set.
    const reactionSet = readReactionsValue(slide.attrs.reactions);
    warnings.push(...reactionWarnings(baseId, reactionSet.issues));
    // Structure proposes the divider, the author disposes (see sectionDividerDecision).
    // The slide's layout before its cards are looked at (authored-layout.mjs slideLayoutPlan, which
    // the editor runs too): tokens, then content, then the divider default, then chart-only. Quote
    // forms, ticket 10: the address under the quotation is adopted as its source line there, as
    // slide-quote-reading.mjs readSlideBlocks does for the app's check before a quote write.
    // A Run's extra slide (work-files ticket 25, run-extras.mjs) has no outline lines: its paragraphs are
    // made from its text as typed, and are read here instead of lexing, so nothing in the text is structure.
    const presetBlocks = slide.treeNode?._runExtraBlocks;
    const frameImageExplicit = hasExplicitFrameImage(slide.attrs, sectionDefaultsMap[slide.sectionTitle], deckDefaults);
    const lex = Array.isArray(presetBlocks) ? () => presetBlocks.map((block) => ({ ...block })) : lexMarkdownBlocks;
    const layoutPlan = slideLayoutPlan(slide, lex, frameImageExplicit);
    const { dividerDecision, rawBlocks } = layoutPlan;
    if (dividerDecision.structural && !dividerDecision.divider) {
      warnings.push(`divider-default-suppressed-by-tokens:${slide.id}:${dividerDecision.authorTokens.join(", ")}`);
    }
    let layout = layoutPlan.layout;
    // Wire timeline presentation attr from the slide heading onto every timeline block:
    //   {timeline=rail|columns|compact|horizontal|spine|pills}  → presentation mode (else auto)
    for (const b of rawBlocks) {
      if (b && b.type === "timeline") {
        if (slide.attrs.timeline) b.mode = slide.attrs.timeline;
      }
    }
    let blocks = mapBlocksToLayout(layout, rawBlocks, slide.attrs);
    for (const block of blocks) {
      if (block.type === "mindmap" && block.nodes?.length > 1 && block.nodes.some((node) => node.children?.length)) {
        block.rootLabel = slide.title;
      }
    }
    let iconlistVariant = "";
    let statementOptions = null;
    let backgroundTint = "";

    // Round B value vocabularies. Bare {iconlist} pins NO variant — T28 (Dominik, 2026-09-17)
    // makes the absence of an {iconlist=…} VALUE the auto rule (≤3 items → boxes, >3 → plain
    // icon rows, decided in 06-block-renderers), so only an explicit value may pin one.
    // Bare {statement} stays its unchanged default; explicit unknown values warn and
    // deliberately fall back to those defaults.
    if (slide.attrs.iconlist != null) {
      const variant = slide.attrs.iconlist === true ? "" : String(slide.attrs.iconlist).trim().toLowerCase();
      if (variant === "list" || variant === "boxes") iconlistVariant = variant;
      else if (variant) warnings.push(`iconlist-unknown:${variant}`);
      // The value form is still an icon list even though it bypasses the bare-word dictionary —
      // but it must never override a list style the author wrote: assign only when no authored
      // token resolved a list style, so {numbered}{iconlist=list} stays numbers (the variant is
      // still recorded) and {iconlist=list} alone still becomes icons. Token order cannot
      // resurrect the override: attrs are a map, resolved before this runs.
      // (the assignment itself is authored-layout.mjs impliedListStyle, below)
    }
    // ADR-0028 §6: {numbered=mono|plain|styled} picks how a numbered list draws its number
    // (mono is the default and needs no class; square is the old name, still accepted silently). Like {iconlist=…}, the value form is still a
    // numbered list when no authored token resolved a list style; an authored style wins, and the
    // recorded style applies wherever the list does render numbers.
    let numberStyle = "";
    if (slide.attrs.numbered != null) {
      const variant = slide.attrs.numbered === true ? "" : String(slide.attrs.numbered).trim().toLowerCase();
      if (variant === "plain" || variant === "styled") numberStyle = variant;
      else if (variant && variant !== "mono" && variant !== "square") warnings.push(`numbered-unknown:${variant}`);
    }
    // {iconlist=…} first, then {numbered=…}: the list style either implies when the author wrote
    // none (authored-layout.mjs impliedListStyle, which the editor runs too).
    {
      const implied = impliedListStyle(slide.attrs);
      if (implied !== slide.attrs.liststyle) slide.attrs.liststyle = implied;
    }
    // ADR-0028 §10, ticket 02 (29 Sep): a statement's options are separate choices — sidebar,
    // background, alignment, bar and sidebar colour — and the older one-word options
    // ({statement=default|centred|tint|bar|full|poster}, {claim=plain|bar}, the deck's
    // `claim_style:`) are presets over them. statement-options.mjs is the one resolver; only the
    // statement layout reads the result (07-assembly), so other layouts are unaffected.
    if (layout === "statement" || slide.attrs.statement != null) {
      statementOptions = resolveStatementOptions(slide.attrs, { deckClaimStyle: meta.claim_style ?? meta["claim-style"] ?? "" });
      warnings.push(...statementOptions.warnings);
      // The sidebar colour is the section-accent vocabulary pinned on this one slide. A `##`
      // statement's {accent=…} already colours its whole section (checked there).
      if (layout === "statement" && statementOptions.accent && slide.nodeLevel !== 2
        && !accentForDeckColour(statementOptions.accent, modelPaletteFor(deckPalette))) {
        warnings.push(`accent-unknown:${statementOptions.accent}`);
      }
    }
    // {accent=…} below a `##` means something only on a statement slide (its sidebar colour);
    // anywhere else it is still the section-only trigger out of place.
    if (slide.misplacedAccentLevel && layout !== "statement") {
      warnings.push(`section-only-trigger-level:${slide.id}:accent:${slide.misplacedAccentLevel}`);
    }
    if (slide.attrs.bg != null && slide.attrs.bg !== true) {
      const name = String(slide.attrs.bg).trim().toLowerCase();
      const tint = backgroundTintForName(name);
      if (tint) backgroundTint = tint;
      else warnings.push(`bg-unknown:${name}`);
    }
    // mapBlocksToLayout may REBUILD the timeline block from a nested list — re-apply the
    // authored presentation mode so {timeline=dynamic|…} survives the mapping.
    if (slide.attrs.timeline) {
      for (const b of blocks) {
        if (b && b.type === "timeline") b.mode = slide.attrs.timeline;
      }
    }
    for (const block of blocks) {
      if (block?.type === "table") block.style = tableStyle(slide.attrs);
    }
    // Wire the flow diagram direction from the slide heading onto every flow block:
    //   {flow=horizontal|vertical|loop|branch}  (default horizontal). An unknown value falls
    //   back to horizontal at render time.
    if (slide.attrs.flow) {
      for (const b of blocks) {
        if (b && b.type === "flow") b.direction = slide.attrs.flow;
      }
    }
    // Layout batch 2 (2026-06-12). Chart shape: {chart=bar|pie|line} (or the {barchart} etc.
    // bare words) rides onto every chart block; default bar at render time.
    if (slide.attrs.chart != null && slide.attrs.chart !== true) {
      for (const b of blocks) {
        if (b && b.type === "chart" && !b.objectToken) b.shape = slide.attrs.chart;
      }
    }
    if (layout === "equation") {
      const shape = (slide.attrs.equation === true || !slide.attrs.equation) ? "circle" : String(slide.attrs.equation).toLowerCase();
      for (const b of blocks) {
        if (b && b.type === "equation") b.shape = shape;
      }
    }
    // Contrast variant vocabulary locked in the 2026-07-13 design round. Only these authored
    // values ride onto the block; an unknown value warns and deliberately falls back to the
    // default device. {contrast=cards} remains retired and silent.
    // {contrast=cards} retired 2026-07-11 (legacy broken design) — falls back to the ledger.
    if (slide.attrs.contrast === "cards") delete slide.attrs.contrast;
    if (slide.attrs.contrast != null && slide.attrs.contrast !== true) {
      const variant = String(slide.attrs.contrast);
      if (new Set(["ledger", "rows", "tint", "flip"]).has(variant)) {
        for (const b of blocks) {
          if (b && b.type === "contrast") b.variant = variant;
        }
      } else {
        warnings.push(`contrast-variant-unknown:${variant}`);
      }
    }
    // {blocks:RxC} — an explicit rows×cols grid the author set on a grid/tiles heading. Attach the
    // parsed dims to every tiles block so the render uses the authored column count (otherwise the
    // tiles auto-balance via chooseBalancedColumns). Invalid values are ignored (warn).
    if (slide.attrs.blocks != null && slide.attrs.blocks !== true) {
      const dims = parseGridDims(slide.attrs.blocks);
      if (dims) {
        for (const b of blocks) {
          // image-grid honours the same explicit RxC pin as tiles (column count only).
          if (b && (b.type === "tiles" || b.type === "image-grid")) b.dims = dims;
        }
      } else {
        warnings.push(`blocks-unparsed:${slide.attrs.blocks}`);
      }
    }
    // Fix 4: a system-map centre label can be authored via {centre=…} (alias {center=…}) on
    // the slide heading. Default stays "result" (applied at render time when centre is unset).
    const centreLabel = slide.attrs.centre ?? slide.attrs.center;
    if (centreLabel != null && centreLabel !== true) {
      for (const b of blocks) {
        if (b && b.type === "system-map") b.centre = centreLabel;
      }
    }
    // Deck-level palette: a {palette=green} on any heading sets the deck cycle (first seen wins,
    // unless frontmatter already set it). Not a per-slide attr — it tints the whole deck.
    if (!deckPalette && slide.attrs.palette != null && slide.attrs.palette !== true) {
      deckPalette = String(slide.attrs.palette).trim().toLowerCase();
    }
    // Design-fixes batch: {multicolour} colours the system-map satellites from a varied palette
    // (default stays the single accent). The flag rides on the slide attrs; mark the block so
    // renderBlock emits the multicolour class.
    if (slide.attrs.multicolour) {
      for (const b of blocks) {
        if (b && b.type === "system-map") b.multicolour = true;
      }
    }
    // Concept map: surface any relation line that did not match `A -label- B` (never a silent drop).
    for (const b of blocks) {
      if (b && b.type === "conceptmap") {
        for (const line of b.unparsed || []) warnings.push(`conceptmap-unparsed:${line}`);
      }
      // Chart (layout batch 2): surface items with no parseable number the same way.
      if (b && b.type === "chart") {
        for (const line of b.unparsed || []) warnings.push(`chart-unparsed:${line}`);
      }
      // image-grid (ADR-0021): bullets that couldn't be paired to an image are not silently
      // dropped into a stray list — warn so the author pins them as labels or uses #### cards.
      if (b && b.type === "image-grid" && b.strayLabels) {
        warnings.push(`image-grid-stray-labels:${slide.title || ""}:${b.strayLabels}`);
      }
    }
    // OPT-IN list styling. `{numbered}` / `{iconlist}` / `{logolist}` / `{plainlist}` resolve via
    // the Trigger Dictionary to {liststyle=numbers|icons|logos|plain}; stamp that onto every
    // feature-list block on the slide. An unrecognised value is dropped + warned.
    // Unstyled feature lists can take the automatic treatment for assigned point icons.
    // {annotated}: children render as a right-hand annotation column inside each card.
    if (slide.attrs.sublist === "aside") {
      for (const b of blocks) {
        if (b && b.type === "feature-list") b.sublist = "aside";
      }
    }
    if (slide.attrs.liststyle != null && slide.attrs.liststyle !== true) {
      if (LIST_STYLES.has(slide.attrs.liststyle)) {
        for (const b of blocks) {
          if (b && b.type === "feature-list") b.liststyle = slide.attrs.liststyle;
          if (b && b.type === "feature-list" && iconlistVariant) b.iconlistVariant = iconlistVariant;
          if (b && b.type === "feature-list" && numberStyle) b.numberStyle = numberStyle;
        }
      } else {
        warnings.push(`unknown-liststyle:${slide.attrs.liststyle}`);
      }
    }
    // {group} (2026-06-13): mark the slide's feature-list(s) so the whole list reveals as one
    // beat (data-reveal-group in the render; MODE_SELECTOR treats it as a single unit).
    if (slide.attrs.revealgroup === true) {
      for (const b of blocks) {
        if (b && b.type === "feature-list") b.revealGroup = true;
      }
    }
    const fromHashCards = slide.cards.length > 0;
    // ADR-0022 CAROUSEL. `#### ` cards (each #### = one sub-slide) and the `{carousel}` trigger
    // (each top-level block = one sub-slide) produce a CAROUSEL of FULL-BLEED sub-slides, reusing
    // the existing data-exclusive stepping. STATIC #### exceptions keep their ADR-0021 treatment:
    //   • {image-grid} + #### → static image-grid cells (all visible),
    //   • {contrast} + 2-3 #### groups → static side-by-side comparison,
    //   • {cards=grid} → the static cards grid.
    // The auto stepped MEDIA gallery is removed (ADR-0022): 2+ images with no ####/{carousel} now
    // fall through to the normal media/copy-visual layout (a grid on one slide + the lightbox).
    // Which of the card treatments the slide gets, and the layout it is then drawn in:
    // authored-layout.mjs cardsLayoutDecision (the editor runs it too; slide-containers.mjs
    // slideContainerKind is the same decision for the app's check before a quote write). In its
    // order of precedence:
    //   compare        {compare} with 2+ #### groups: the first two are the halves;
    //   image-grid     {image-grid} + #### cards: static grid cells;
    //   static-compare {contrast} + 2-3 #### groups: a static side-by-side comparison;
    //   carousel       #### cards on the cards default, {carousel}, or {cards=stepped} over a flat list;
    //   static-cards   {cards=grid|rows} on #### cards, or an adaptive flat-list {cards}.
    const cardsDecision = cardsLayoutDecision({ layout, attrs: slide.attrs, cardCount: slide.cards.length });
    const isCardsRows = slide.attrs.cards === "rows";

    if (cardsDecision.kind === "compare") {
      // {compare} (ADR-0005): the first two #### groups become the two equal halves. Each half's
      // heading is its small-caps mono label; its lines become the half's content (statements
      // or lists). The slide's own title is nav-only (assembly hides it, like {quote}); half B
      // reveals as one beat (MODE_SELECTOR carries `.layout-compare .compare-half.half-b`).
      const halves = slide.cards.slice(0, 2).map((c) => ({
        label: c.title || "",
        blocks: featurizeCardBlocks(quotifyCardBlocks(lexMarkdownBlocks(c.lines))),
      }));
      layout = cardsDecision.layout;
      blocks = [{ type: "compare", halves }];
    } else if (cardsDecision.kind === "image-grid") {
      // {image-grid} + #### cards: the cards become the GRID CELLS (image on top, the card's
      // title + text as the note beneath) — a static all-visible grid, NOT a carousel.
      const galleryCards = slide.cards.flatMap((c) => splitQuoteCards(c.title, featurizeCardBlocks(quotifyCardBlocks(lexMarkdownBlocks(c.lines)))));
      blocks = [...blocks.filter((b) => !(b && b.type === "image-grid")), { type: "image-grid", cells: galleryCards }];
      const igDims = slide.attrs.blocks != null && slide.attrs.blocks !== true ? parseGridDims(slide.attrs.blocks) : null;
      if (igDims) blocks[blocks.length - 1].dims = igDims;
    } else if (cardsDecision.kind === "static-compare") {
      // {contrast} + 2-3 #### groups = a STATIC side-by-side comparison (both columns visible).
      const galleryCards = slide.cards.flatMap((c) => splitQuoteCards(c.title, featurizeCardBlocks(quotifyCardBlocks(lexMarkdownBlocks(c.lines)))));
      layout = cardsDecision.layout;
      blocks = [{ type: "cards", title: slide.title, kicker: autoKicker(slide), cards: galleryCards, stepped: false, staticCompare: true }];
    } else if (cardsDecision.kind === "carousel") {
      // CAROUSEL. Build one full-bleed sub-slide per #### card (each card's content run through the
      // sub-slide layout pipeline), or — for {carousel}/{cards=stepped} with no #### — one sub-slide
      // per top-level block. Stash on the record as `carousel`; renderSlideContent wraps each in the
      // existing data-exclusive stepping container as a full-bleed `.card.carousel-subslide`.
      layout = cardsDecision.layout;
      // The parent carousel head owns the shared context (section eyebrow · parent title), so a
      // sub-slide draws ITS OWN title only — no repeated section kicker (ADR-0022).
      const subKicker = "";
      if (fromHashCards) {
        // Leading top-level blocks BEFORE the first #### are shared context for the carousel. Split
        // them: a leading MEDIA block (image/embed/video) becomes a leading FULL-BLEED sub-slide
        // (the shared figure gets its own frame); a leading PROSE paragraph (a citation/source) is
        // kept as the slide body so the assembly re-emits it as a quiet .slide-source line below the
        // frames — never dropped (the old gallery behaviour, preserved for carousels).
        const MEDIA = new Set(["image", "embed", "video"]);
        const leadMedia = rawBlocks.filter((b) => MEDIA.has(b.type));
        const leadProse = rawBlocks.filter((b) => !MEDIA.has(b.type));
        const leadSubs = leadMedia.map((b) => buildCarouselSubSlide("", featurizeCardBlocks([b]), subKicker));
        // Each #### card → one sub-slide. (Quote-splitting is a card-chrome nicety; a sub-slide is a
        // full slide, so a card with multiple quotes simply renders both — no per-quote split.)
        const cardSubs = slide.cards.map((c) => {
          const subBlocks = featurizeCardBlocks(quotifyCardBlocks(lexMarkdownBlocks(c.lines)));
          return buildCarouselSubSlide(c.title, subBlocks, subKicker, c);
        });
        slide.carousel = [...leadSubs, ...cardSubs];
        // The leading media cards come before the #### cards: the sequencer gives them beats of
        // their own, so a beat's card index is the card's place in the drawn carousel.
        if (slide.treeNode) slide.treeNode._carouselLeadCards = leadSubs.length;
        blocks = mapBlocksToLayout("cards", leadProse);
      } else {
        // {carousel}/{cards=stepped}: every top-level block becomes a sub-slide — nothing is left
        // over for a shared body.
        slide.carousel = carouselSubSlidesFromBlocks(rawBlocks, subKicker);
        blocks = [];
        if (slide.carousel.length === 0) {
          // Ticket 10: {carousel} over a heading with no blocks has no sub-slide to show, so with
          // {notitle} the slide rendered fully blank. Say so, and let the heading show instead.
          warnings.push(`carousel-empty:${slide.attrs.id || slide.id}`);
          slide.attrs = { ...slide.attrs, notitle: false };
        }
      }
    } else if (cardsDecision.kind === "static-cards") {
      // STATIC cards GRID — all cards visible at once (ADR-0021), NOT a carousel. #### cards forced
      // static via {cards=grid}, or an adaptive flat-list {cards}. Source-paragraph extraction
      // happens in the assembly (cards layout).
      const galleryCards = fromHashCards
        ? slide.cards.flatMap((c) => splitQuoteCards(c.title, featurizeCardBlocks(quotifyCardBlocks(lexMarkdownBlocks(c.lines)))))
        : cardsFromList(rawBlocks);
      if (galleryCards) {
        const sourceList = !fromHashCards
          ? rawBlocks.find((block) => block && block.type === "list" && Array.isArray(block.items) && block.items.length)
          : null;
        layout = cardsDecision.layout;
        blocks = fromHashCards ? blocks : [];
        blocks = [...blocks, {
          type: "cards",
          title: slide.title,
          kicker: autoKicker(slide),
          cards: galleryCards,
          stepped: false,
          numbered: slide.attrs.liststyle === "numbers" || sourceList?.ordered === true,
          // Ticket 21 — the cards Icons option: {icons} (and its alias {iconlist}) resolve to
          // liststyle=icons; the renderer gives every card an accent icon from the same
          // pipeline an icon list uses (per-item {icon=…}, deck `icons:` map, vocabulary).
          icons: slide.attrs.liststyle === "icons"
        }];
        // The bare word {iconlist} resolves to the same liststyle=icons as {icons}, so the alias is
        // read off the authored heading / Trigger line (the value form {iconlist=…} sets the attr).
        const authoredRaw = `${slide.treeNode?.headingLine ?? ""}\n${slide.treeNode?.triggerLine ?? ""}`;
        const authoredIconlist = slide.attrs.iconlist != null
          || /\{(?:[^}]*[\s,])?iconlist(?=[\s,}])[^}]*\}/.test(authoredRaw);
        if (authoredIconlist) warnings.push(`cards-iconlist-alias:${slide.attrs.id || slide.id}`);
      }
    }
    // Opening heuristic: the first non-section-title slide becomes the opening UNLESS an
    // explicit {role=…} is set. E7 records whether this opening came from the heuristic (vs
    // an explicit attr) so the auto title-slide pass can demote it — the auto deck-title
    // slide takes the opening role and the first authored slide becomes plain content.
    // A heading with children carries the divider role by DERIVATION — unless the author's own
    // tokens took the slide over (the divider layout is gone, so its role must go with it: a
    // tokened parent heading compiles exactly like the same heading without children), or unless
    // the author named a role outright, which always wins over the derivation.
    const derivedSectionRole = dividerDecision.divider || (slide.isSection && !dividerDecision.structural)
      ? (slide.nodeLevel <= 2 ? "section-title" : "subsection-title")
      : "";
    const requestedSectionRole = slide.nodeLevel === 2 && slide.attrs.role === "section-title" ? "section-title"
      : slide.nodeLevel > 2 && slide.section && slide.attrs.role === "subsection-title" ? "subsection-title" : "";
    const parsedRole = slide.attrs.role === "section-title" || slide.attrs.role === "subsection-title"
      ? ""
      : slide.attrs.role;
    if (parsedRole && slide.isSection) {
      warnings.push(`role-token-overrides-structure:${slide.id}:${parsedRole}`);
    }
    // ADR-0023 §2a: {title=compact} is a RETIRED treatment. The compact kicker-title form no
    // longer exists, so the token is accepted (old decks must not start erroring) and renders as
    // the layout's own regime — the hint is how the author learns it now does nothing.
    if (slide.attrs.titleDisplay === "compact") warnings.push(`retired-title-compact:${slide.id}`);
    // A Run's extra slide (work-files ticket 25) is never the deck's opening by position, and does not take that
    // place from the talk's first slide.
    const heuristicOpening = !parsedRole && !slide.isSection && !presetBlocks
      && slides.filter((s) => s.role !== "section-title" && s.role !== "subsection-title" && s.runExtra !== true).length === 0;
    const role = normalizeRole(parsedRole || requestedSectionRole || derivedSectionRole || (heuristicOpening ? "opening" : "content"), warnings, slide.id);

    // Push one slide record, de-duplicating its id against slides already emitted.
    const emit = (record) => {
      let finalId = record.id;
      let suffix = 2;
      while (slides.some((s) => s.id === finalId)) {
        warnings.push(`duplicate-slide-id:${finalId}`);
        finalId = `${record.id}-${suffix}`;
        suffix += 1;
      }
      const finalRecord = { ...record, id: finalId };
      // 0.38 ticket 05: settle {play-on-next} on the slide's files before anything renders them
      // ({nostep} drops it, it wins over {autoplay}, an image or an embed cannot take it).
      resolvePlayOnNext([finalRecord.blocks, finalRecord.carousel, finalRecord.cards], { noStep: finalRecord.noStep === true, slideId: finalId }, (warning) => warnings.push(warning));
      if (finalRecord.poll && finalId !== record.id) {
        finalRecord.poll = rebasePollDefinition(finalRecord.poll, finalId);
      }
      slides.push(finalRecord);
    };

    // ADR-0023 §5 rule 2: a quote with no attribution is attributed to the slide's own title,
    // recorded on the block (`citeFromTitle`) so every consumer — markup, corpus census,
    // projections, handout — sees the same attribution.
    // Quote forms: decide the form first; a quote that draws as a form is never split, and a form
    // that refuses re-enters annotateQuoteLayout and the splitter as the Plain quote it is.
    annotateQuoteSlide(blocks, layout, slide.attrs, slide.title, baseId, (warning) => warnings.push(warning));
    annotateQuoteLayout(blocks, layout, baseId, (warning) => warnings.push(warning));
    annotateCodeLayout(blocks, layout, baseId, (warning) => warnings.push(warning));
    // AI chat / terminal simulations: parse the fence the layout tag names (chat, chat-lanes, terminal, terminal-agent).
    annotateSimulationLayout(blocks, layout, slide.attrs, { id: baseId, title: slide.title }, (warning) => warnings.push(warning));
    // ADR-0033 §1: text that cannot fit at the type floor. The compiler estimates the same condition
    // the presenter's autofitContent reports at runtime (data-text-fit="too-long").
    annotateTextLayout({
      blocks,
      layout,
      title: slide.title,
      regime: slide.titleTop === true ? "top" : slide.split ? "left" : (({ sidebar: "left", top: "top" })[titleRegimeForLayout(layout)] || ""),
    }, baseId, (warning) => warnings.push(warning));

    const timelineHorizontal = slide.attrs.timeline === "horizontal"
      || slide.attrs.timeline === "spine"
      || slide.attrs.timeline === "pills"
      || slide.attrs.timeline === "dynamic"
      || blocks.some((b) => b && b.type === "timeline" && ["horizontal", "spine", "pills", "dynamic"].includes(b.mode));

    const record = {
      id: baseId,
      section: slide.section,
      sectionAccent: slide.sectionAccent || "",
      subsection: slide.subsection || "",
      nodeLevel: slide.nodeLevel,
      isSection: slide.isSection,
      role,
      layout,
      // Whether the layout was set by an EXPLICIT trigger (e.g. {statement}) vs inferred from
      // content. An explicit layout renders DETERMINISTICALLY — the adaptive "sparse" title-density
      // enlargement (which collapses a left rail to a stacked big-title) is suppressed, so e.g.
      // {statement} is always side-by-side regardless of how short the content is. Inferred layouts
      // still adapt (a near-empty untriggered slide is "basically a title" and may enlarge).
      explicitLayout: slide.attrs.layout != null || slide.attrs.statement != null,
      iconlistVariant,
      statementOptions,
      backgroundTint,
      designContent: hasDesignContent(rawBlocks),
      sourceLine: slide.sourceLine, // 1-based line of this slide's heading (cursor↔strip sync)
      // Quote forms, ticket 10: the slide's `form` names a form (its own token or the talk's `triggers:`). Only then
      // does the phone text read a quoted paragraph and its source as a quote and its attribution (slide-script.mjs).
      // Absent on every other slide, so a slide with no form has the record it always had. It paints nothing, so it
      // is left out of the picture key (pictureKeyForSlide, 10-projections.mjs): a slide keeps its thumbnail.
      ...(layout === "quote" && quoteFormIsSet(slide.attrs.form) ? { quoteFormSet: true } : {}),
      sourceMarkdown: Array.isArray(slide.sourceLines) ? slide.sourceLines.join("\n").trimEnd() : "",
      // Folded layouts only: the source the phone text view parses (slide-script.mjs), covering
      // the folded children. Absent elsewhere, so the script reads sourceMarkdown.
      ...(checkScriptSource != null
        ? { scriptSourceMarkdown: checkScriptSource }
        : Array.isArray(slide.scriptSourceLines)
          ? { scriptSourceMarkdown: slide.scriptSourceLines.join("\n").trimEnd() }
          : {}),
      // ADR-0039: no small line above a title unless the slide supplies one ({kicker=…}) or the deck
      // asks for section labels (`section_labels: on`). A subsection divider no longer prints its
      // parent section's name there by default (it did under ADR-0028 §7).
      kicker: autoKicker(slide),
      navTitle: slide.title,
      title: slide.title,
      // Plain view ticket 07 (spec T14): `{icon=NAME}` written on the heading line itself, in an
      // authored group, is the title's icon (the tree's node.titleIcon; titleIconOfNode resolves
      // it as a list item's explicit icon is resolved). Nothing else puts an icon in a title: not
      // the slide's Trigger line, not the front matter's `triggers:` default (both land in
      // slide.attrs, which is deliberately NOT read here), not braces glued to the heading's text.
      // `{title-icon=above}` stacks the icon over the title; it only places an icon the heading
      // has, so it may come from any level (heading, Trigger line, deck default).
      ...(titleIconOfNode(slide.treeNode) ? { titleIcon: titleIconOfNode(slide.treeNode), ...(slide.attrs["title-icon"] === "above" ? { titleIconAt: "above" } : {}) } : {}),
      ...(authoredPoll ? { poll: authoredPoll } : {}),
      // Ticket 04: what the audience bar and the presenter chip offer on this slide — stored ids
      // (`agree`, `custom:Too fast`), [] for off. Absent is the standard three.
      ...(reactionSet.mode !== "standard" ? { reactions: reactionSet.ids } : {}),
      // Authored stepping mode: {mode=reveal|focus} activates that mode on arrival. The legacy
      // {reveal=steps} attr is kept as an alias for {mode=reveal} (documented; migrate lazily).
      mode: simulationMode(layout, resolveAuthoredMode(slide.attrs)),
      titleMode: slide.attrs.titleDisplay || "",
      ...(slide.attrs["media-title"] === "overlay" ? { mediaTitle: "overlay" } : {}),
      // {notitle}: drop the on-slide heading (nav-only sr-only h1 stays). Title-less statement etc.
      noTitle: slide.attrs.notitle === true,
      // {columns} column count: explicit {cols=N} (also set by {2col}/{3col}); empty = auto.
      colsCount: slide.attrs.cols != null && slide.attrs.cols !== true ? String(slide.attrs.cols) : "",
      // Title placement (2026-06-09 title spec). {titletop} forces top; {split=35|50|30} tunes the
      // left rail (and implies it). Horizontal timeline → top (the track needs full width).
      titleTop: slide.attrs.titletop === true,
      // {nostep}: this slide never steps — shown all at once even under a sticky presenter mode.
      noStep: slide.attrs.nostep === true,
      // {novalues}: chart value labels hidden (shape-only comparison).
      noValues: slide.attrs.novalues === true,
      // ADR-0023 §4: which claim treatment a wholly bold paragraph takes on this slide —
      // {claim=plain|bar} on the slide, else the deck's `claim_style:`, else plain (C1).
      claimStyle: resolveClaimStyle(slide.attrs, meta),
      // ADR-0033 §4: how two or three screenshots in a row are drawn — {screenshots=frames|fanned}
      // on the slide, else the deck's `screenshot_style:`, else window frames.
      screenshotStyle: resolveScreenshotStyle(slide.attrs, meta),
      // ADR-0033 §4: a list whose lines each carry a screenshot — {shotlist=beside|stacked} on the
      // slide, else the deck's `screenshot_list:`, else beside lines.
      shotList: resolveShotList(slide.attrs, meta),
      // ADR-0033 §5: columns too narrow for their words change shape unless {narrowcols=off} on the
      // slide or `narrow_columns: off` on the deck says otherwise.
      narrowColumns: resolveNarrowColumns(slide.attrs, meta),
      // 0.38 ticket 03 (ADR-0034): Next walks this slide's still images in the zoomed view —
      // {image-steps} / {no-image-steps} on the slide, else the deck's `image_steps:`, else off.
      imageSteps: resolveImageSteps(slide.attrs, meta),
      // 0.38 ticket 02: {emphasis-steps} — bold, underline, strikethrough and highlight in the
      // slide body each appear on a press of Next. {nostep} on the same slide switches it off.
      emphasisSteps: resolveEmphasisSteps(slide.attrs),
      // {font-body=xs|s|m|l|xl} / {font-title=…}: per-slide type-ramp override (m = ramp default).
      fontBody: ["xs","s","m","l","xl"].includes(String(slide.attrs["font-body"] ?? "")) ? slide.attrs["font-body"] : "",
      fontTitle: ["xs","s","m","l","xl"].includes(String(slide.attrs["font-title"] ?? "")) ? slide.attrs["font-title"] : "",
      // Container-mode section (ADR-0007, Task 6): the mode + ORDERED direct-child ids, stamped
      // onto the section <section> (07-assembly) so the runtime can paint the Card Table / rail /
      // strip. The beat stream is the runtime's preferred source, but grid-linear emits no
      // grid-returns — this build-time list is its authoritative fallback. Continuation
      // (spine-split) children are kept: they emit real beats.
      ...(() => {
        const a = slide.attrs;
        const mode = a["grid-linear"] === true ? "grid-linear"
          : a["grid-zoom"] === true ? "grid-zoom"
            : (a.contents === true || a.contents === "strip") ? "contents" : "";
        if (!mode) return {};
        const childIds = slide.treeNode && Array.isArray(slide.treeNode.children)
          ? slide.treeNode.children.filter((c) => c && c.id).map((c) => c.id)
          : [];
        return {
          containerMode: mode,
          containerVariant: a.contents === "strip" ? "strip" : "",
          containerChildIds: childIds
        };
      })(),
      // Countdown ELEMENT (layout batch 2): {countdown=30s} (+ optional countdown-style=bar) or
      // the {countdown-digits-30s} sugar. Parsed to whole seconds here so the markup never
      // carries an unvalidated duration; unparseable → warning + element dropped (never silent).
      // Chrome, not content: ignored by stepping and projections.
      // Section timer rides on every slide of the section (runtime re-arms on section change).
      ...(slide.sectionTimerSeconds ? { sectionTimerSeconds: slide.sectionTimerSeconds, sectionTimerShow: slide.sectionTimerShow } : {}),
      // Presenter reminder (2026-06-12): {remind="text"} + {remind-at=hh:mm} (wall clock) or
      // {remind-in=45min} (from presentation start). Presenter window only; flashes until
      // dismissed. Validated here so the markup never carries an unparseable time.
      ...(() => {
        const text = slide.attrs.remind;
        if (text == null || text === true || !String(text).trim()) return {};
        const at = slide.attrs["remind-at"];
        const after = slide.attrs["remind-in"];
        if (at != null && at !== true) {
          const m = String(at).trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
          if (m) return { remindText: String(text), remindAtMinutes: Number(m[1]) * 60 + Number(m[2]) };
          warnings.push(`remind-unparsed:${at}`);
          return {};
        }
        if (after != null && after !== true) {
          const seconds = parseCountdownDuration(after);
          if (seconds && seconds > 0) return { remindText: String(text), remindInSeconds: seconds };
          warnings.push(`remind-unparsed:${after}`);
          return {};
        }
        warnings.push(`remind-missing-time:${String(text).slice(0, 40)}`);
        return {};
      })(),
      ...(() => {
        const raw = slide.attrs.countdown;
        if (raw == null || raw === true) return {};
        const seconds = parseCountdownDuration(raw);
        if (seconds == null || seconds <= 0) {
          warnings.push(`countdown-unparsed:${raw}`);
          return {};
        }
        const style = slide.attrs["countdown-style"] === "bar" ? "bar" : "digits";
        return { countdownSeconds: seconds, countdownStyle: style };
      })(),
      // {sidebar}: the left title rail renders as a solid dark panel (PPT "Sidebar title" look).
      titleStyle: slide.attrs.titlestyle === "sidebar" ? "sidebar" : "",
      // 0.37 ticket 04: the top title's look (kicker | label | tab) and the Tab's tone (soft) —
      // slide > section > deck (title-look.mjs). Named apart from `title_style` (poster variant).
      ...(() => {
        const { look, tone } = resolveTitleLook(slide.attrs || {}, sectionDefaultsMap[slide.sectionTitle] || {}, deckDefaults, meta);
        return { titleLook: look, titleLookTone: tone };
      })(),
      split: slide.attrs.split != null && slide.attrs.split !== true ? String(slide.attrs.split).trim() : "",
      // Ticket 13: {page-60|70|80} (key embedsplit) — raw text here, validated against a fixed set
      // where it is stamped (slot-composition.mjs).
      embedSplit: slide.attrs.embedsplit != null && slide.attrs.embedsplit !== true ? String(slide.attrs.embedsplit).trim() : "",
      // Wide timelines (horizontal track + the spine) take the full slide width → top-title.
      timelineHorizontal,
      blocks: (slide.attrs.cards === "rows"
        ? blocks.map((b) => (b && b.type === "cards" ? { ...b, rows: true } : b))
        : blocks),
      // ADR-0022: carousel sub-slides (when this slide is a carousel). renderSlideContent steps
      // these as full-bleed frames in the existing data-exclusive container.
      ...(Array.isArray(slide.carousel) && slide.carousel.length ? { carousel: slide.carousel } : {}),
      reuse: defaultReuseForRole(role),
      openingFromHeuristic: heuristicOpening,
      notes: slide.notes.length ? { html: markdownLinesToHtml(slide.notes) } : "",
      // Wave 1, task 2: resolved frame descriptor — title rail, image, icons, align, section label.
      frame: frameFor(slide),
      // SD-14: whether image= was explicitly authored (vs the builtin default "left"); the split
      // layout only activates when image was explicitly set so existing mixed slides are unchanged.
      frameImageExplicit,
      // 2026-07-08: whether title=/sidebar was explicitly authored (vs the builtin "top").
      // An explicit {title=top} must SHOW the title on layouts that hide it by default
      // (quote, statement); without this flag the resolved frame always reads "top".
      frameTitleExplicit: frameTitleExplicitFor(slide),
      // Work-files ticket 25: a Run's extra slide is plain text as typed (07-assembly.mjs renders its title and
      // paragraphs escaped) and its phone text is its paragraphs as typed (slide-script.mjs).
      ...(presetBlocks ? { runExtra: true, scriptBlocks: presetBlocks.map((block) => ({ type: "p", text: block.text, plain: true })) } : {})
    };

    // OVERFLOW = AUTO-SPLIT (the chosen default for spine/pills/horizontal timelines). A timeline
    // with more stops than its mode holds (TIMELINE_STOPS_PER_SLIDE, timeline-layout.mjs) becomes
    // several continuation slides — each a proper, generously-spaced track of ≤cap stops, cut into
    // balanced parts, same title plus a "(n/N)" marker, distinct ids. One timeline block thus emits
    // N slides; nav/overview/projections all derive from the `slides` array, so they count the
    // continuations correctly. Only applies when the timeline is the slide's single block (a mixed
    // slide is left intact and simply renders its stops — the cap is a legibility default, not a
    // hard constraint). The continuation ids were reserved in the tree by
    // dedupeTreeIdsAndInsertSequenceSplits, so the outline, sequencer and every id consumer already
    // know these slides exist.
    const continuationIds = Array.isArray(slide.continuationIds) ? slide.continuationIds : [];
    const timelineParts = timelineContinuationParts(blocks, timelineBlockFieldsFromStops);
    if (timelineParts) {
      timelineParts.forEach((partBlock, idx) => {
        const marker = `(${idx + 1}/${timelineParts.length})`;
        emit({
          ...record,
          id: idx === 0 ? baseId : (continuationIds[idx - 1] || `${baseId}-${idx + 1}`),
          // Each continuation is a full track over its slice of stops; all other block fields survive.
          blocks: [partBlock],
          title: record.title ? `${record.title} ${marker}` : marker,
          navTitle: record.navTitle ? `${record.navTitle} ${marker}` : marker,
          // Only the first continuation inherits the opening-heuristic flag (others are content).
          role: idx === 0 ? record.role : normalizeRole("content", warnings, baseId),
          openingFromHeuristic: idx === 0 ? record.openingFromHeuristic : false
        });
      });
      return;
    }

    // ADR-0023 §9: a quote-only slide whose quote does not fit the one panel becomes several
    // continuation slides through the SAME mechanism — ids `<id>--2`, `<id>--3`, the same title
    // and nav title (no marker: the panel carries "n / N"), role content after the first, cite on
    // the last part only. Same single-block condition as the timeline.
    const quoteParts = splitQuoteSlideBlocks(blocks, layout);
    if (quoteParts) {
      quoteParts.forEach((partBlocks, idx) => {
        emit({
          ...record,
          id: idx === 0 ? baseId : (continuationIds[idx - 1] || `${baseId}--${idx + 1}`),
          blocks: partBlocks,
          role: idx === 0 ? record.role : normalizeRole("content", warnings, baseId),
          openingFromHeuristic: idx === 0 ? record.openingFromHeuristic : false
        });
      });
      return;
    }

    emit(record);
  }

  function visitNodes(nodes, visitor) {
    for (const node of nodes || []) {
      visitor(node);
      visitNodes(node.children || [], visitor);
    }
  }

  let needsLegacyWarning = false;
  const outlineVersion = Number(meta.outline_version ?? meta["outline-version"]);
  if (Number.isFinite(outlineVersion) && outlineVersion < 2) needsLegacyWarning = true;
  visitNodes(root.children, (node) => {
    if (node.attrs?.sub) needsLegacyWarning = true;
  });
  if (needsLegacyWarning && !warnings.includes("legacy-outline")) warnings.push("legacy-outline");

  function allTreeNodes() {
    const out = [];
    visitNodes(root.children, (node) => out.push(node));
    return out.sort((a, b) => (a.sourceLine || 0) - (b.sourceLine || 0));
  }

  const nodeSourceEndLines = new Map();
  {
    const nodesByLine = allTreeNodes();
    for (let i = 0; i < nodesByLine.length; i += 1) {
      const node = nodesByLine[i];
      const next = nodesByLine[i + 1];
      nodeSourceEndLines.set(node, next?.sourceLine ? next.sourceLine - 1 : rawSourceLines.length);
    }
  }

  // `authoredKeys`, when supplied, collects every attribute key this node set ITSELF via a stray
  // trigger line — the caller seeds it with the heading's own trigger group. It is how the divider
  // decision tells an author's token from a deck-wide `triggers:` default (both land in `attrs`).
  // Trigger-shaped content lines fold into the slide's attrs (authored-layout.mjs, which the editor
  // runs too; slide-attrs.mjs foldContentTriggerLines is the same fold for the app's quote checks).
  const contentLinesAndAttrs = (node, attrs, { emitWarnings = true, authoredKeys = null } = {}) =>
    nodeContentLinesAndAttrs(node, attrs, { warnings: emitWarnings ? warnings : null, authoredKeys });

  // How many slides a tree node will emit, and the id separator for its continuations: `-N` for
  // a spine/pills/horizontal timeline over its stop cap, `--N` for a quote split across panels (ADR-0023 §9).
  function continuationSplitForNode(node) {
    if (!node || node._sequenceOnly) return { count: 1, separator: "-" };
    // The node read up to its mapped blocks, by the function the app's check before a quote write uses too.
    const { attrs, layout, blocks } = probeNodeSlide(node, deckTriggerDefaults, mapBlocksToLayout);
    const timelineParts = timelineContinuationParts(blocks, timelineBlockFieldsFromStops);
    if (timelineParts) return { count: timelineParts.length, separator: "-" };
    // The quote's cite decides the last part's budget; the title fills a missing cite (§5 rule 2)
    // exactly as flushSlide will, so the probe and the emitted split agree.
    annotateQuoteSlide(blocks, layout, attrs, node.title, "", () => {});
    return { count: quoteSplitCountForBlocks(blocks, layout), separator: "--" };
  }

  function dedupeTreeIdsAndInsertSequenceSplits() {
    const seen = new Set();
    let generated = 1;
    const reserve = (base) => {
      let finalId = base;
      let suffix = 2;
      while (seen.has(finalId)) {
        warnings.push(`duplicate-slide-id:${finalId}`);
        finalId = `${base}-${suffix}`;
        suffix += 1;
      }
      seen.add(finalId);
      return finalId;
    };
    const sequenceOnlyNode = (id, nodeTitle, level) => ({
      level,
      title: nodeTitle,
      attrs: { id },
      id,
      contentLines: [],
      notesLines: [],
      children: [],
      sourceLine: null,
      headingLine: "",
      triggerLine: "",
      _sequenceOnly: true
    });
    const rewrite = (nodes) => {
      const nextNodes = [];
      for (const node of nodes || []) {
        const base = (typeof node.id === "string" && node.id.trim())
          || (typeof node.attrs?.id === "string" && node.attrs.id.trim())
          || slugify(node.title)
          || `slide-${generated}`;
        generated += 1;
        const finalId = reserve(base);
        node.id = finalId;
        node.attrs = { ...(node.attrs || {}), id: finalId };
        node.children = rewrite(node.children || []);
        // Folded carousel children do not emit DOM slide records, but they remain real authored
        // sequence nodes. Reserve/dedupe their ids in the same namespace as rendered slides.
        if (Array.isArray(node._sequenceCarouselChildren)) {
          node._sequenceCarouselChildren = rewrite(node._sequenceCarouselChildren);
        }
        const { count: splitCount, separator } = continuationSplitForNode(node);
        if (splitCount > 1) {
          node._sequenceContinuationIds = [];
          for (let idx = 2; idx <= splitCount; idx += 1) {
            const continuationId = reserve(`${finalId}${separator}${idx}`);
            node._sequenceContinuationIds.push(continuationId);
          }
        }
        nextNodes.push(node);
        for (const continuationId of node._sequenceContinuationIds || []) {
          nextNodes.push(sequenceOnlyNode(continuationId, node.title, node.level));
        }
      }
      return nextNodes;
    };
    root.children = rewrite(root.children || []);
  }

  function buildSourceLines(node) {
    if (!node.sourceLine) return [];
    const endLine = nodeSourceEndLines.get(node) || node.sourceLine;
    return rawSourceLines.slice(node.sourceLine - 1, endLine);
  }

  // The phone text view's (and the Links slide's) source for a slide that folded its children
  // (absorbFoldedChildren): the source ranges of what the slide draws, joined in source order --
  // its own block, then each drawn child's own block. Null for every other slide, whose script
  // reads sourceMarkdown. Kept apart from sourceLines, which the Library, merge identity, search
  // and tags read as the slide's own block.
  function buildFoldedScriptSourceLines(node) {
    if (!node.sourceLine || !Array.isArray(node._scriptSourceRanges)) return null;
    return node._scriptSourceRanges.flatMap(([start, end]) => rawSourceLines.slice(start - 1, end));
  }

  function sectionTimerFrom(nodeAttrs) {
    if (nodeAttrs.timer == null || nodeAttrs.timer === true) return null;
    const timerSeconds = parseCountdownDuration(nodeAttrs.timer);
    if (timerSeconds && timerSeconds > 0) {
      return {
        sectionTimerSeconds: timerSeconds,
        sectionTimerShow: nodeAttrs["timer-show"] === "audience" ? "audience" : "presenter"
      };
    }
    warnings.push(`section-timer-unparsed:${nodeAttrs.timer}`);
    return null;
  }

  function emitNodeSlides(nodes, context = {}) {
    for (const node of nodes || []) {
      if (node._sequenceOnly) continue;
      const isSection = (node.children || []).length > 0;
      // A Run's extra slide (work-files ticket 25) takes none of the talk-wide `triggers:` defaults: it is always a
      // `list` slide of plain paragraphs, so its text reaches only renderBlock and renderSlideHead, which escape it.
      const attrs = slideAttrsFromNode(node, Array.isArray(node._runExtraBlocks) ? {} : deckTriggerDefaults);
      const current = { ...context };

      if (node.level !== 2) {
        for (const { name, key } of SECTION_ONLY_TRIGGER_KEYS) {
          // {accent=…} is also a statement slide's sidebar colour (ticket 02): whether it is out of
          // place is known only once the slide's layout is (flushSlide).
          if (key === "accent") continue;
          if (Object.prototype.hasOwnProperty.call(node.attrs || {}, key)) {
            warnings.push(`section-only-trigger-level:${node.id}:${name}:${node.level}`);
          }
        }
      }

      if (node.level === 2) {
        current.section = { id: node.id, title: node.title };
        const requestedAccent = attrs.accent == null || attrs.accent === true ? "" : String(attrs.accent).trim().toLowerCase();
        if (requestedAccent && !accentForSectionName(requestedAccent, modelPaletteFor(deckPalette))) {
          warnings.push(`accent-unknown:${requestedAccent}`);
          current.sectionAccent = "";
        } else {
          current.sectionAccent = requestedAccent;
        }
        // {section-colour=…} on the `##` heading: this section's lead colour, over the rotation.
        const leadWord = attrs["section-colour"];
        if (leadWord != null && leadWord !== true) {
          const lead = sectionLeadName(leadWord);
          if (lead) sectionLeadOverrides.set(node.id, lead);
          else warnings.push(`section-colour-unknown:${String(leadWord).trim()}`);
        }
        const timer = sectionTimerFrom(attrs);
        current.sectionTimer = timer || null;
        current.subsection = null;
        sections.push(current.section);
      } else if ((isSection || node.attrs?.role === "subsection-title") && node.level > 2 && current.section) {
        current.subsection = { id: node.id, section: current.section.id, title: node.title };
        subsections.push(current.subsection);
      }

      const authoredKeys = new Set(Object.keys(node.attrs || {}));
      const lines = contentLinesAndAttrs(node, attrs, { authoredKeys });
      slide = {
        id: node.id,
        title: node.title,
        attrs,
        section: current.section ? current.section.id : "",
        sectionTitle: current.section ? current.section.title : "",
        sectionAccent: current.sectionAccent || "",
        subsection: current.subsection ? current.subsection.id : "",
        sourceLine: node.sourceLine || null,
        lines,
        cards: Array.isArray(node._foldedCards)
          ? node._foldedCards
          : Array.isArray(node._compareHalves) ? node._compareHalves : [],
        notes: Array.isArray(node.notesLines) ? [...node.notesLines] : [],
        sourceLines: buildSourceLines(node),
        scriptSourceLines: buildFoldedScriptSourceLines(node),
        nodeLevel: node.level,
        isSection,
        authoredAttrKeys: [...authoredKeys],
        misplacedAccentLevel: node.level !== 2 && Object.prototype.hasOwnProperty.call(node.attrs || {}, "accent") ? node.level : 0,
        treeNode: node,
        continuationIds: Array.isArray(node._sequenceContinuationIds) ? node._sequenceContinuationIds : [],
        ...(current.sectionTimer || {})
      };
      flushSlide();
      slide = null;

      emitNodeSlides(node.children || [], current);
    }
  }

  // {compare} (ADR-0005 "50/50 comparison"): unlike an ordinary heading-is-slide parent (whose
  // `####` children each become their own slide), a compare heading ABSORBS its first two `####`
  // children as the two halves of ONE slide. Fold them onto the node as `_compareHalves` and empty
  // node.children BEFORE dedupe + sequencing, so the compare node reads as a leaf everywhere: the
  // sequencer emits a single beat and emitNodeSlides emits a single slide (cards = the two halves).
  // Deliberately scans raw contentLines, including trigger-shaped text in code fences: this is the
  // established container-fold contract, distinct from the fence-aware content lexer below.
  // The fold itself is authored-layout.mjs foldChildLayoutNodes: the editor runs it too, to know
  // which headings are slides and what each slide holds.
  foldChildLayoutNodes(root.children, { deckTriggerDefaults, warnings, nodeSourceEndLines });

  dedupeTreeIdsAndInsertSequenceSplits();
  // Work-files ticket 25: a compile for a Run puts that Run's extra slides (from its Run record, never from the
  // outline) after their chosen slides.
  const runExtras = run ? { runId: run.id, slides: placeRunExtraNodes(root, run) } : null;
  emitNodeSlides(root.children);

  // Ticket 08 (ADR-0032 amendment point 5): the talk's pre-work form, read from the id-resolved
  // tree by the same reader the app uses, with every slide the section emitted (presenting leaves
  // them out). Its right answers stay on the model; no audience output reads it.
  const prework = preworkFromTree(root);
  for (const finding of preworkFindings(root, prework)) {
    warnings.push(`${finding.code}:${finding.slideId}${finding.detail ? `:${finding.detail}` : ""}`);
  }
  const retired = preworkRetiredFinding(root);
  if (retired) warnings.push(`${retired.code}:${retired.slideId}`);
  // Board slides fed by a step, with the compiled deck's slide ids and positions (ticket 11). A feed that
  // names a work file's step (`{results=<file id>/<step id>}`, 0.40 ticket 27) needs no pre-work section, so
  // the list is also on the model by itself.
  const resultsFeeds = preworkFeedsFromTree(root).map((feed) => {
    const index = slides.findIndex((s) => s.id === feed.slideId);
    return index >= 0 ? { ...feed, number: index + 1 } : feed;
  });
  if (prework) {
    prework.slideIds = slides.filter((s) => s.section === prework.sectionId).map((s) => s.id);
    prework.feeds = resultsFeeds;
  }

  const syntheticNode = (id, nodeTitle, attrs = {}) => ({
    level: 2,
    title: nodeTitle,
    attrs: { id, ...attrs },
    id,
    contentLines: [],
    notesLines: [],
    children: [],
    sourceLine: null,
    headingLine: "",
    triggerLine: ""
  });

  // OPENING-FIRST ORDERING. An authored {role=opening} slide that lives inside a section is
  // preceded in markup by that section's auto section-title slide, so the deck would otherwise
  // OPEN on a section divider with the real opening as slide 2 (the bug KCL surfaced). The
  // opening must come first. Move the divider for the section CONTAINING the opening to AFTER
  // the opening slide; if the opening is that section's ONLY content slide, the divider existed
  // only to hold the opening — drop it entirely. (Auto deck-title bookends are unshifted to the
  // very front below, so they are already first; this pass is for authored in-section openings.)
  let openingBeatPatch = null;
  {
    const openingIdx = slides.findIndex((s) => s.role === "opening" && !s.openingFromHeuristic);
    if (openingIdx >= 0) {
      const opening = slides[openingIdx];
      const sectionId = opening.section;
      if (sectionId) {
        const dividerIdx = slides.findIndex(
          (s) => s.role === "section-title" && s.section === sectionId && s.layout === "section-title"
        );
        // Only act when the divider precedes the opening (the broken order). A divider already
        // after the opening means the deck author placed it deliberately — leave it alone.
        if (dividerIdx >= 0 && dividerIdx < openingIdx) {
          const contentInSection = slides.filter(
            (s) => s.section === sectionId && s.role !== "section-title" && s.role !== "subsection-title"
          );
          // A Run's extra slides placed right after the divider (work-files ticket 25: "after" the section) go with
          // it, so they stay after the divider once the opening is in front. None in a talk's own compile.
          let followerCount = 0;
          while (dividerIdx + 1 + followerCount < openingIdx && slides[dividerIdx + 1 + followerCount].runExtra === true) followerCount += 1;
          const [divider, ...followers] = slides.splice(dividerIdx, 1 + followerCount);
          // Indices after the splice shifted left; recompute the opening's position.
          const newOpeningIdx = slides.findIndex((s) => s === opening);
          if (contentInSection.length > 1) {
            // Section also holds real content beyond the opening: keep the divider, but after it.
            slides.splice(newOpeningIdx + 1, 0, divider, ...followers);
            openingBeatPatch = { dividerId: divider.id, openingId: opening.id, dropDivider: false, followerIds: followers.map((f) => f.id) };
          } else {
            // (An extra slide is content of the section, so it keeps the divider; were one here, it stays.)
            if (followers.length) slides.splice(newOpeningIdx + 1, 0, ...followers);
            openingBeatPatch = { dividerId: divider.id, openingId: opening.id, dropDivider: true };
          }
          // else: the opening was the section's only slide — divider dropped (suppressed).
        }
      }
    }
  }

  // 0.41 (ADR-0039): intro-then-none. The section card introduces the topic; a slide after it in the
  // same section paints no top title (07-assembly renders its head nav-only and stamps no look, so
  // the content re-centres in the band, slide-foundations.css). A slide before any card keeps the
  // plain top title. Decided here, after the slide order is final, because it reads the order.
  slides.forEach((s, index) => {
    if (s.titleLook !== "intro-then-none") return;
    s.titleLook = "";
    s.titleLookTone = "";
    if (s.role !== "section-title" && s.role !== "subsection-title" && followsSectionCard(slides, index)) s.titleLookHidden = true;
  });

  // 0.41 ticket 03 (ADR-0039): tab-strip. The pills name the slide's section's slides in their final
  // order, the current one filled; a long section is cut to the pills around the current one
  // (sectionStrip). 07-assembly draws them; a slide added after this point (the generated links
  // slide) gets its own pill alone there.
  slides.forEach((s, index) => {
    if (s.titleLook === "tab-strip") s.titleStrip = sectionStrip(slides, index);
  });

  // E7 — AUTO BOOKENDS. Every deck gets an opening title slide and a closing thanks slide
  // unless the outline already supplies one or frontmatter opts out.
  //
  // Opening: a `deck-title` slide (role opening, layout title) built from frontmatter —
  // deck title + author + event/subtitle. Suppressed when the outline already declares an
  // explicit {role=opening} slide, or frontmatter sets `auto_title_slide: false`. When the
  // auto title slide is added, any opening role that came from the first-content heuristic
  // (not an explicit attr) is demoted to content so the auto slide owns the opening.
  const hasExplicitOpening = slides.some((s) => s.role === "opening" && !s.openingFromHeuristic);
  // Tri-state (Ticket 10): ABSENT means "generate it", so only an explicit off suppresses the
  // slide. Before this, only the YAML boolean `false` counted — a quoted `"false"` was ignored.
  const autoTitleFlag = readDeckFlag(meta.auto_title_slide);
  if (autoTitleFlag.state === "unreadable") warnings.push(`deck-flag-unknown:auto_title_slide:${autoTitleFlag.raw}`);
  const wantTitleSlide = autoTitleFlag.state !== "off" && !hasExplicitOpening;
  if (wantTitleSlide) {
    for (const s of slides) {
      if (s.role === "opening" && s.openingFromHeuristic) {
        s.role = "content";
        s.reuse = defaultReuseForRole("content");
      }
    }
    const eventLine = meta.event || meta.subtitle || "";
    // ADR-0015: the auto title slide defaults to the locked 30/70 sidebar Poster; frontmatter
    // `title_style: split|banner` picks the other locked variants. ADR-0023 §6: the poster block
    // is built by the ONE emitter an authored {title} slide also goes through (title-poster.mjs).
    const titleAccent = posterAccentFor(meta);
    // Plain view ticket 07: an icon written on the `#` line is drawn in the poster's title.
    const deckTitleIcon = titleIconOfNode({ titleIcon: tree.deckTitleIcon?.icon });
    const titleBlocks = [posterBlockFor(
      { meta, title, subtitle: meta.subtitle || "", titleIcon: deckTitleIcon, titleIconAt: tree.deckTitleIcon?.at },
      { role: "opening" }
    )];
    slides.unshift({
      id: "deck-title", section: "", role: "opening", layout: "title",
      kicker: eventLine, navTitle: title, title,
      titleMode: "show", blocks: titleBlocks,
      titleAccent,
      reuse: defaultReuseForRole("opening"), notes: "",
      frame: { ...FRAME_BUILTINS }
    });
    root.children.unshift(syntheticNode("deck-title", title, { role: "opening" }));
  }
  // Convert authored bookends first so the generated closing can read the rendered title poster.
  applyAuthoredPosters(slides, meta);
  const palette = modelPaletteFor(DECK_PALETTES.includes(deckPalette) ? deckPalette : "");

  // Closing: a `deck-thanks` slide (role ending, layout closing). Suppressed when an
  // authored slide already declares {role=ending} or frontmatter sets
  // `auto_thanks_slide: false`. The generated closing uses the opening treatment, with
  // `thanks` (default "Thank you") as the heading and `cta` as its supporting line.
  const hasEnding = slides.some((s) => s.role === "ending");
  const autoThanksFlag = readDeckFlag(meta.auto_thanks_slide);
  if (autoThanksFlag.state === "unreadable") warnings.push(`deck-flag-unknown:auto_thanks_slide:${autoThanksFlag.raw}`);
  const wantThanksSlide = autoThanksFlag.state !== "off" && !hasEnding;
  if (wantThanksSlide) {
    const thanks = typeof meta.thanks === "string" && meta.thanks.trim() ? meta.thanks.trim() : "Thank you";
    const cta = typeof meta.cta === "string" ? meta.cta.trim() : "";
    const titleAccent = posterAccentFor(meta);
    const closingPoster = posterBlockFor(
      { meta, title: thanks, subtitle: cta },
      { role: "opening" }
    );
    const classic = deckLookForPalette(palette) === "classic";
    if (classic || closingPoster.variant === "poster") {
      const titleSlide = slides.find((s) => s.layout === "title" && s.role === "opening")
        ?? (classic ? undefined : slides.find((s) => s.layout === "title"));
      const openingPoster = titleSlide?.blocks?.find((block) => block.type === "title-poster" && block.variant === closingPoster.variant);
      if (openingPoster?.data.titleIcon) {
        closingPoster.data.titleIcon = openingPoster.data.titleIcon;
        if (classic || openingPoster.data.titleIconAt === "above") closingPoster.data.titleIconAt = "above";
      }
    }
    if (closingPoster.variant !== "poster") closingPoster.data.keepBookendAssets = true;
    const suppliedContacts = meta.contact_links ?? meta.contacts;
    if (suppliedContacts && typeof suppliedContacts === "object") {
      const contacts = Object.entries(suppliedContacts).flatMap(([key, value]) => {
        const rawUrl = typeof value === "string" ? value : value?.url;
        if (typeof rawUrl !== "string") return [];
        const url = rawUrl.trim();
        if (!url || (hideEmail && /^mailto:/i.test(url))) return [];
        const label = typeof value?.label === "string" ? value.label.trim() : key.trim();
        return [{ label: label || url, url }];
      });
      if (contacts.length) closingPoster.data.contacts = contacts;
    }
    slides.push({
      id: "deck-thanks", section: "", role: "ending", layout: "closing",
      kicker: "", navTitle: thanks, title: thanks,
      titleMode: "show", blocks: [closingPoster], generatedClosing: true,
      titleAccent,
      reuse: defaultReuseForRole("ending"), notes: "",
      frame: { ...FRAME_BUILTINS }
    });
    root.children.push(syntheticNode("deck-thanks", thanks, { role: "ending" }));
  }

  // Title Posters reserve a sidebar slot for the handout QR (ADR-0015); layouts without that
  // slot retain the established corner treatment. Keyed off the poster block first so an
  // authored bookend (which need not carry the opening/ending ROLE) gets the same sidebar QR.
  const handoutUrl = typeof meta.handout_url === "string" && meta.handout_url.trim() ? meta.handout_url.trim() : "";
  if (handoutUrl) {
    for (const s of slides) {
      const titlePoster = (s.blocks || []).find((block) => block.type === "title-poster" && (s.generatedClosing || block.variant === "poster" || block.variant === "closing"));
      if (titlePoster) titlePoster.data = { ...(titlePoster.data || {}), handoutUrl };
      else if (s.role === "opening" || s.role === "ending") {
        (s.blocks = s.blocks || []).push({ type: "qr", url: handoutUrl, label: "Handout", domainOnOverflow: true });
      }
    }
  }

  // SD-17: collect deck-level links from raw source lines (after all slide-push passes).
  const deckLinks = collectDeckLinks(slides);
  // Auto-append a links slide when frontmatter opts in and no explicit {links} slide exists.
  const hasLinksSlide = slides.some((s) => s.layout === "links");
  // Ticket 10: this used to test `=== true` strictly, so a quoted `links_index: "true"` — what a
  // hand-authored outline or any quoting YAML writer produces — was silently dead.
  const linksIndexFlag = readDeckFlag(meta.links_index ?? meta["links-index"]);
  if (linksIndexFlag.state === "unreadable") warnings.push(`deck-flag-unknown:links_index:${linksIndexFlag.raw}`);
  const wantLinksIndex = deckFlagOn(linksIndexFlag) && !hasLinksSlide;
  // An opted-in links index with nothing to list emits no slide. Say so: the author asked for a
  // surface and got none, and the reason (no `[text](https://…)` anywhere) is not guessable.
  if (wantLinksIndex && deckLinks.length === 0) warnings.push("links-index-empty:links_index");
  if (wantLinksIndex && deckLinks.length > 0) {
    slides.push({
      id: "deck-links", section: "", role: "content", layout: "links",
      kicker: "", navTitle: "Links", title: "Links",
      titleMode: "show", blocks: [], reuse: defaultReuseForRole("content"), notes: "",
      frame: { ...FRAME_BUILTINS },
      // The talk's title look reaches the generated links slide too (no section: intro-then-none
      // has no card to follow, so it keeps the plain title).
      ...(() => {
        const { look, tone } = resolveTitleLook({}, {}, deckDefaults, meta);
        return look === "intro-then-none" ? { titleLook: "", titleLookTone: "" } : { titleLook: look, titleLookTone: tone };
      })()
    });
    root.children.push(syntheticNode("deck-links", "Links"));
  }
  // Work-files ticket 25: a Run's extra slides placed after the closing slide (and its end ones after them) go
  // past the generated closing slides, to the very end (run-extras.mjs settleRunExtraTail).
  if (runExtras) settleRunExtraTail(slides, root.children, runExtras.slides);
  // The deck's final slide order, after the opening is put in front and the tail settled: the one order a pathway
  // Run's slide list takes its extra slides' places from (run-extras.mjs withRunExtraIds).
  if (runExtras) runExtras.order = slides.map((s) => s.id);

  // H2 — attach the subsection list to each section record so consumers can group section →
  // subsection without re-scanning slides. (Backward compatible: sections kept their existing
  // shape; `subsections` is an added field.)
  for (const sec of sections) {
    sec.subsections = subsections.filter((sub) => sub.section === sec.id);
  }
  const beatRenderId = (beat) => beat?.context?.container === "carousel"
    ? beat.context.sectionId
    : beat?.slideId;
  const applyOpeningFirstBeatPatch = (rawBeats) => {
    if (!openingBeatPatch) return rawBeats;
    const beatsOut = rawBeats.slice();
    const dividerIdx = beatsOut.findIndex((beat) => beat.slideId === openingBeatPatch.dividerId);
    if (dividerIdx < 0) return beatsOut;
    const [dividerBeat] = beatsOut.splice(dividerIdx, 1);
    if (openingBeatPatch.dropDivider) return beatsOut;
    // The extra slides that moved with the divider (above): their beats move with its beat.
    const followerIds = new Set(openingBeatPatch.followerIds || []);
    const followerBeats = [];
    for (let index = beatsOut.length - 1; index >= 0; index -= 1) {
      if (followerIds.has(beatsOut[index].slideId)) followerBeats.unshift(...beatsOut.splice(index, 1));
    }
    let openingLastIdx = -1;
    beatsOut.forEach((beat, index) => {
      if (beatRenderId(beat) === openingBeatPatch.openingId) openingLastIdx = index;
    });
    if (openingLastIdx < 0) {
      beatsOut.splice(dividerIdx, 0, dividerBeat, ...followerBeats);
    } else {
      beatsOut.splice(openingLastIdx + 1, 0, dividerBeat, ...followerBeats);
    }
    return beatsOut;
  };
  const assertBeatRecordAgreement = (rawBeats) => {
    const slideIds = new Set(slides.map((s) => s.id));
    const represented = new Set();
    for (const beat of rawBeats) {
      const foldedCarouselParent = beat.context?.container === "carousel" ? beat.context.sectionId : "";
      if (slideIds.has(beat.slideId)) represented.add(beat.slideId);
      else if (foldedCarouselParent && slideIds.has(foldedCarouselParent)) represented.add(foldedCarouselParent);
      else warnings.push(`beats-records-mismatch:${beat.slideId}`);
    }
    for (const s of slides) {
      if (!represented.has(s.id)) {
        warnings.push(`beats-records-mismatch:${s.id}`);
      }
    }
    return rawBeats;
  };
  // Each slide's section lead (the Ocean look stamps it; classic ignores it). Resolved here, once, from the talk's own
  // sections, so a slide copied from another talk ({from=…}) takes this talk's colour for the section it sits in.
  const sectionLeads = resolveSectionLeads({
    sections: sections.map((section) => ({ id: section.id, override: sectionLeadOverrides.get(section.id), prework: prework?.sectionId === section.id })),
    setting: sectionColours,
    bold: palette === "ocean-bold",
  });
  for (const s of slides) s.sectionLead = (s.section && sectionLeads.bySection.get(s.section)) || sectionLeads.outside;
  const beats = assertBeatRecordAgreement(
    applyOpeningFirstBeatPatch(sequence(root, { warn: (warning) => warnings.push(warning) }))
  );
  return {
    title, sourceType: "markdown-outline", adapter: "markdown-outline-v2",
    contentSchemaVersion: "markdown-outline-v2", warnings, sections, subsections, slides, beats,
    ...(prework ? { prework } : {}),
    ...(runExtras ? { runExtras } : {}),
    ...(resultsFeeds.length ? { resultsFeeds } : {}),
    ...(deckLinks.length ? { deckLinks } : {}),
    ...(durationSeconds ? { durationSeconds } : {}),
    ...(deckFont ? { deckFont } : {}),
    ...(liveLookAhead ? {} : { liveLookAhead: false }),
    warnAtMinutes, urgentAtMinutes,
    ...(license ? { license } : {}),
    palette,
    brandLogoColour,
    // LAYER 2 (drop-in): a frontmatter `icons:` block (concept phrase → icon name) becomes the
    // deck-level override map. Built once and threaded into the icon vocabulary.
    icons: (meta && typeof meta.icons === "object" && !Array.isArray(meta.icons)) ? meta.icons : null,
    meta,
    sourceModel: {
      section_count: sections.length,
      subsection_count: subsections.length,
      slide_count: slides.length,
      roles: Object.fromEntries([...slideRoles].map((roleName) => [roleName, slides.filter((s) => s.role === roleName).length])),
      reuse: slides.reduce((summary, s) => {
        const importance = s.reuse?.importance || defaultReuseForRole(s.role).importance;
        summary[importance] = (summary[importance] || 0) + 1;
        return summary;
      }, {})
    }
  };
}

const MIME_TYPES = new Map([
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);

const AUDIO_MIME_TYPES = new Map([
  [".mp3", "audio/mpeg"],
  [".m4a", "audio/mp4"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
]);
const VIDEO_MIME_TYPES = new Map([
  [".mp4", "video/mp4"],
  [".m4v", "video/x-m4v"],
  [".webm", "video/webm"],
  [".mov", "video/quicktime"],
]);
// Local-video inline budget: a video at or under this size is base64-inlined into the rendered
// HTML, so every single-file export stays genuinely portable. A LARGER video stays a file
// reference — playable in the app bundle and in the full HTML beside dist/assets/ — and the share
// exports swap it for its poster/placeholder. Override: --video-inline-limit <MB>.
// Default 20 MB (2026-06-19, ADR-0028): TalkWeaver's intended use is SHORT clips (a converted GIF,
// a few-second screen capture), which it compiles in-process with no CLI flag, so the default must
// cover them — otherwise a 15 MB clip becomes a broken asset-reference in a self-contained
// present/backup HTML. Bigger clips are out of scope (an optional ffmpeg compression step is the
// future path for them); they still degrade gracefully to a file reference + poster.
const VIDEO_INLINE_LIMIT_BYTES = (() => {
  const i = args.indexOf("--video-inline-limit");
  const mb = i !== -1 ? Number(args[i + 1]) : NaN;
  return (Number.isFinite(mb) && mb >= 0 ? mb : 20) * 1024 * 1024;
})();

// The backup export's media contract (Ticket 11, 2026-09-12). The backup sweep compiles EVERY
// changed talk in the MAIN process on a timer, unattended — so one media-heavy deck must never be
// able to exhaust the heap. It could: a talk with 208MB of local video inlined to a 433MB HTML
// string, four copies live at once, was a 2.28GB OOM ~13.6s after launch. These are the ONLY
// defaults that differ from the present/preview/publish path, which stays exactly as it was (it
// compiles one deck, on demand, for a user who is watching it happen).
// Measured on the real offender (322MB of assets, 2026-09-12): a 64MB deck budget still wrote a
// 95MB backup file and spent 702MB of main-process heap, because base64 inflates source bytes by
// ~4/3 before the HTML is assembled. Video is therefore never inlined into a backup at all — it
// is always the poster or the placeholder frame — and the remaining budget governs IMAGES only.
export const BACKUP_EXPORT_MEDIA_OPTIONS = Object.freeze({
  videoInlineLimitBytes: 0,
  mediaInlineBudgetBytes: 16 * 1024 * 1024,
  largeMediaMode: "poster"
});

// The thumbnail render's media contract (2026-09-15). Same failure class as the backup sweep
// above, a different entry point: the Slide Browser renders thumbnails for every talk whose
// prints are missing, one talk at a time, unattended, in the MAIN process. Preview 7 opened a
// new compiler namespace (so every talk's prints were missing) and gave the browser its own
// lane (so the editor strip no longer aborted the chain), and the chain walked all 84 vault
// talks. The heaviest deck carries 44MB of images and 102MB in 25 videos; inlined, its fullHtml
// is a 200+MB string, copied again by markSlidePreviewHtml, hashed, and written to disk. The
// installed 0.31.0-preview.7 died twice on 2026-09-15 (07:04 and 07:23) with the main process
// at 3.8-3.9GB against a 4096MB V8 ceiling.
//
// A thumbnail shows a POSTER, never a playing clip — the capture settles on the poster frame —
// so no thumbnail render has ever needed a video byte. Images stay unbounded: a thumbnail whose
// pictures are missing is not a thumbnail. There is deliberately no mediaInlineBudgetBytes here.
export const THUMBNAIL_MEDIA_OPTIONS = Object.freeze({
  videoInlineLimitBytes: 0,
  largeMediaMode: "poster"
});

// A refused video in a backup has nothing to point at — the backup folder holds one lone HTML
// file with no assets/ beside it — so a poster-mode refusal gets this placeholder frame rather
// than an empty black box. Inline SVG, a few hundred bytes, no external reference.
const REFUSED_VIDEO_POSTER =
  "data:image/svg+xml;base64," +
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#1b1a18"/>' +
      '<circle cx="640" cy="330" r="64" fill="none" stroke="#b9b2a4" stroke-width="6"/>' +
      '<path d="M620 298l52 32-52 32z" fill="#b9b2a4"/>' +
      '<text x="640" y="452" fill="#b9b2a4" font-family="system-ui,sans-serif" font-size="30" text-anchor="middle">' +
      "Video kept outside this backup copy</text></svg>"
  ).toString("base64");

// One mechanism, two entry points. The `--video-inline-limit` CLI flag supplies the DEFAULT
// per-video limit; prepareSource's `videoInlineLimitBytes` option overrides it for one compile.
// Both resolve here, so the flag and the option can never drift apart.
//
// `mediaInlineBudgetBytes` is the per-DECK ceiling that the per-file limit alone could not give:
// a talk can hold two hundred screenshots no one of which is large. Leaving it unset means
// Infinity — nothing is ever refused on budget grounds and the standing paths are untouched.
// `largeMediaMode` decides what a refused video shows: 'asset-only' (today's share export — the
// relative path plus whatever poster the author provided) or 'poster' (backups, which also get
// the placeholder frame above when the author provided no poster).
export function createMediaInlineBudget(options = {}) {
  const positive = (value) => (Number.isFinite(value) && value >= 0 ? value : null);
  const perVideo = positive(options.videoInlineLimitBytes) ?? VIDEO_INLINE_LIMIT_BYTES;
  const deckCap = positive(options.mediaInlineBudgetBytes) ?? Infinity;
  const largeMediaMode = options.largeMediaMode === "poster" ? "poster" : "asset-only";
  // Published pages retain nested widget URIs even when ordinary slide media is externalised.
  // Leave headroom below the 25 MiB page limit for the page, its scripts and its other content.
  const widgetCap = options.limitPublishedWidgets ? 8 * 1024 * 1024 : Infinity;
  const widgetMediaLimit = options.limitPublishedWidgets ? Math.min(perVideo, 4 * 1024 * 1024) : perVideo;
  let spent = 0;
  let widgetSpent = 0;
  const widgetAllowance = (reserve) => Math.max(0, Math.min(deckCap - spent - reserve, widgetCap - widgetSpent));
  return {
    largeMediaMode,
    publishVideo: options.publishVideo,
    publishImage: options.publishImage,
    imageInlineLimitBytes: positive(options.imageInlineLimitBytes) ?? Infinity,
    // Unbounded decks skip the extra stat() the budget would otherwise need per image.
    get bounded() { return deckCap !== Infinity; },
    get deckCapBytes() { return deckCap; },
    get spentBytes() { return spent; },
    // A per-video limit of 0 means "never inline video", which is what a backup export sets.
    allowsVideo(size) { return perVideo > 0 && size <= perVideo && spent + size <= deckCap; },
    allowsImage(size) { return spent + size <= deckCap; },
    spend(size) { spent += size; },
    widgetAllowance,
    allowsWidgetMedia(size) { return widgetMediaLimit > 0 && size <= widgetMediaLimit; },
    spendWidget(size, reserve = 0) {
      if (spent + reserve + size > deckCap || size > widgetCap - widgetSpent) return false;
      spent += size + reserve;
      widgetSpent += size;
      return true;
    }
  };
}

// Read intrinsic pixel dimensions from a raster image buffer WITHOUT decoding/re-encoding it
// (no sips/magick — the bytes are never touched; we only parse the header). Returns
// {width,height} or null for SVG / unknown formats. These dimensions let the renderer cap the
// displayed size at 1x so a small screenshot is never upscaled into blur (the perceived
// "recompression"). PNG: IHDR at byte 16. GIF: little-endian at byte 6. JPEG: scan SOF markers.
// WebP: VP8/VP8L/VP8X header variants.
function imageDimensions(buf) {
  if (!buf || buf.length < 24) return null;
  // PNG: \x89PNG\r\n\x1a\n then IHDR (width/height as big-endian uint32 at offsets 16,20)
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // GIF: "GIF87a"/"GIF89a" then logical screen width/height (little-endian uint16 at 6,8)
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  }
  // JPEG: starts FFD8; walk segments to the first SOF marker (C0..CF except C4/C8/CC)
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let off = 2;
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) { off += 1; continue; }
      const marker = buf[off + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buf.readUInt16BE(off + 5), width: buf.readUInt16BE(off + 7) };
      }
      off += 2 + buf.readUInt16BE(off + 2);
    }
    return null;
  }
  // WebP: "RIFF"...."WEBP" then a VP8 / VP8L / VP8X chunk
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
      buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    const fmt = buf.toString("ascii", 12, 16);
    if (fmt === "VP8 ") return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    if (fmt === "VP8L") {
      const b = buf.readUInt32LE(21);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    if (fmt === "VP8X") {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { width: w, height: h };
    }
  }
  return null;
}

// Data-URI memo: an edit-pause recompile re-read and re-base64-encoded EVERY asset in the deck
// even though none of them changed — for an image-heavy talk that was the bulk of each compile.
// Key by absolute path, validated by mtime+size on every hit (a stat is ~free; readFile + base64
// of a large image is not), so an asset edited on disk is always picked up. LRU-capped by total
// encoded bytes so a long session across many talks can't pin unbounded memory.
const DATA_URI_CACHE_LIMIT_BYTES = 256 * 1024 * 1024;
const dataUriCache = new Map(); // absolute -> { mtimeMs, size, uri, dims }
let dataUriCacheBytes = 0;

// The text read from a slide's pictures (OCR), for the presenter outline's and the exported pages' search
// ("in picture:"). The caller (the app) hands over `options.pictureText`, a plain object from a picture's
// absolute path to its text; the compiler has no OCR of its own. Each slide that draws a picture with text gets
// `slide.pictureText`, which the section carries as data-picture-text. A picture outside the allowed roots is
// never looked up (same containment as the inliner, ADR-0036).
async function addPictureText(model, sourceDir, containment, pictureText) {
  if (!pictureText || typeof pictureText !== "object") return;
  const textOf = new Map();
  async function lookup(src) {
    if (typeof src !== "string" || /^(data:|https?:)/.test(src)) return "";
    if (textOf.has(src)) return textOf.get(src);
    const found = await containment.reference(sourceDir, src);
    const named = found.ok ? [found.path, resolve(sourceDir, src)] : [];
    const text = named.map((path) => pictureText[path]).find((value) => typeof value === "string") || "";
    textOf.set(src, text);
    return text;
  }
  async function collect(value, out) {
    if (!value || typeof value !== "object") return;
    if (value.type === "image") {
      const text = await lookup(value.src);
      if (text && !out.includes(text)) out.push(text);
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) for (const item of child) await collect(item, out);
      else if (child && typeof child === "object") await collect(child, out);
    }
  }
  for (const slide of model.slides) {
    const out = [];
    await collect(slide.blocks, out);
    await collect(slide.carousel, out);
    if (out.length) slide.pictureText = out.join("\n");
  }
}

async function pictureKeysForModel(model, sourceDir, containment) {
  const digestsByPath = new Map();
  async function imageDigest(src) {
    if (typeof src !== "string" || /^(data:|https?:)/.test(src)) return null;
    // The same lookup the inliner uses (ADR-0036): a file outside the allowed roots is never
    // opened, so not even a digest of it reaches the compiled rows.
    const found = await containment.reference(sourceDir, src);
    if (!found.ok) return null;
    const absolute = found.path;
    if (!digestsByPath.has(absolute)) {
      const hash = createHash("sha256");
      try {
        for await (const chunk of createReadStream(absolute)) hash.update(chunk);
        digestsByPath.set(absolute, hash.digest("hex"));
      } catch { return null; }
    }
    return digestsByPath.get(absolute);
  }
  async function collect(value, entries) {
    if (!value || typeof value !== "object") return;
    if (value.type === "image" || value.type === "title-poster") {
      const src = value.type === "image" ? value.src : value.data?.logo;
      const digest = await imageDigest(src);
      if (digest) entries.push([src, digest]);
    }
    // An embedded local page (ticket 11): its placeholder shows the page's own <title>, which is
    // read from the file after these keys are taken, so the file's bytes are part of the picture.
    if (value.type === "embed") {
      const digest = await imageDigest(value.src);
      if (digest) entries.push([value.src, digest]);
    }
    for (const child of Object.values(value)) {
      if (Array.isArray(child)) for (const item of child) await collect(item, entries);
      else if (child && typeof child === "object") await collect(child, entries);
    }
  }
  return Promise.all(model.slides.map(async (slide) => {
    const entries = [];
    await collect(slide.blocks, entries);
    await collect(slide.carousel, entries);
    return pictureKeyForSlide(slide, entries);
  }));
}

async function inlineDataUri(absolute, mime) {
  const info = await stat(absolute);
  const hit = dataUriCache.get(absolute);
  if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) {
    dataUriCache.delete(absolute); // LRU touch: re-insert as most recent
    dataUriCache.set(absolute, hit);
    return hit;
  }
  const data = await readFile(absolute);
  const entry = {
    mtimeMs: info.mtimeMs,
    size: info.size,
    uri: `data:${mime};base64,${data.toString("base64")}`,
    dims: imageDimensions(data)
  };
  if (hit) dataUriCacheBytes -= hit.uri.length;
  dataUriCache.set(absolute, entry);
  dataUriCacheBytes += entry.uri.length;
  for (const [key, value] of dataUriCache) {
    if (dataUriCacheBytes <= DATA_URI_CACHE_LIMIT_BYTES) break;
    dataUriCache.delete(key);
    dataUriCacheBytes -= value.uri.length;
  }
  return entry;
}

// The policy an inlined local embed page runs under (ADR-0036). No 'self' and no `file:`: the page
// may use what it carries inline, data: and blob: URLs it builds, and the web. `http:` and `https:`
// do NOT cover ws:/wss:, so a WebSocket from an embedded page is refused (probed, design 3.1).
// Delivered as <meta>, so it binds the embedded document only.
export const EMBED_PAGE_POLICY = "default-src data: blob: http: https: 'unsafe-inline' 'unsafe-eval'; form-action http: https:";
const EMBED_PAGE_POLICY_META = `<meta http-equiv="Content-Security-Policy" content="${EMBED_PAGE_POLICY}">`;

// The search-row build needs only the title text, without inlining any media.
async function readWidgetTitles(slides, sourceDir, containment) {
  const titles = new Map();
  async function locate(block) {
    if (block?.type === "embed" && !remoteReferenceUrl(block.src) && /\.html?$/i.test(block.src ?? "")) {
      let reading = titles.get(block.src);
      if (!reading) {
        reading = (async () => {
          const file = await containment.reference(sourceDir, block.src);
          if (!file.ok || (await stat(file.path)).size > 512 * 1024) return "";
          return embedPageTitle(await readFile(file.path, "utf8"));
        })().catch(() => "");
        titles.set(block.src, reading);
      }
      const title = await reading;
      if (title) block.pageTitle = title;
    }
    for (const child of block?.blocks ?? []) await locate(child);
    for (const card of block?.cards ?? []) for (const child of card.blocks ?? []) await locate(child);
  }
  for (const slide of slides) for (const block of slide.blocks ?? []) await locate(block);
}

async function inlineAndCollectAssets(model, sourceDir, budget = createMediaInlineBudget(), containment = createAssetContainment([sourceDir])) {
  const collected = []; // { absolute, name }
  if (!sourceDir) return collected;
  // Obsidian (and other editors) write URL-encoded links — `assets/Pasted%20image.png` for a
  // file with real spaces. Resolve the raw form first, then the decoded form (2026-06-10).
  // (Asset bytes themselves are memoized across compiles — see inlineDataUri above.)
  //
  // CONTAINMENT (ADR-0036): every file this function reads comes through `resolveAsset` (or, for a
  // video's sibling poster, `containment.file`), which answers only for a regular file whose real
  // path is inside the allowed roots. The answer carries two paths: `lexical`, the reference as the
  // author wrote it made absolute (its name and extension decide the MIME type and the poster's
  // name, as before), and `real`, the checked file — the ONLY path that is ever opened.
  // A reference that lands outside is `{ outside: true }`: nothing is read or copied, the slide
  // renders as it does for a missing file, and `asset-outside-vault` names the reference as written.
  const resolveAsset = async (src) => {
    const found = await containment.reference(sourceDir, String(src));
    if (found.ok) return { lexical: found.lexical, real: found.path };
    return found.reason === "outside" ? { outside: true } : null;
  };
  // The warning shows the reference as the author wrote it, never the path it resolved to: a build
  // log travels with a shared talk and must not describe this Mac's folders.
  const refuse = (slideId, src) => { model.warnings.push(`asset-outside-vault:${slideId}:${containment.label(src)}`); };
  const used = new Set();
  function uniqueName(src) {
    let name = basename(src);
    let n = 1;
    while (used.has(name)) name = `${basename(src, extname(src))}-${n++}${extname(src)}`;
    used.add(name);
    return name;
  }
  // THE OUTPUT PROPERTY (ADR-0036): the compiled page never carries a local media or embed URL
  // that this function did not itself resolve inside the allowed roots. Every address that comes
  // from talk content leaves here as one of exactly four things:
  //   (i)   a data: URI — made here from a contained file, or written by the author and carrying
  //         its own bytes of the right kind (`data:image/…` for a picture, and so on);
  //   (ii)  `assets/<name>`, for a contained file listed in `collected`;
  //   (iii) an http: or https: URL, decided by PARSING the reference (remoteReferenceUrl), never by
  //         looking for bad spellings;
  //   (iv)  empty.
  // So a reference that is missing, outside, of an unknown type or unreadable is EMPTIED, not left
  // as written: a browser reads the written text as a URL and its reading is wider than a file
  // name's (`file:` URLs, `\` as `/`, tabs dropped), so a page loaded from the talk's folder would
  // fetch a file the compiler never saw. The warning keeps the reference as written.
  const unresolvedBlock = (block) => ({ ...block, src: "", unresolved: true });
  async function stageImage(absolute, mime, info, written, slideId) {
    try {
      const { src, header } = await budget.publishImage(absolute, mime, info);
      return { src, ...(imageDimensions(header) ?? {}) };
    } catch {
      model.warnings.push(`publish-image-unavailable:${slideId}:${containment.label(written)}`);
      return { src: "" };
    }
  }
  // What an unresolved reference is CALLED where the page names it (the "Missing embed" line): never
  // a folder on this Mac. An absolute path is named as in the warning (from its allowed root, else
  // its file name); anything else by the shown-reference rule (as written inside the talk's folder,
  // else its file name). The block keeps this name in place of the reference, so nothing later in
  // the pipeline (renderers, rows, shared pages) holds the path as written.
  const shownName = (src) => (isAbsolute(String(src ?? "")) ? containment.label(src) : shownReference(src));
  const carriesOwnBytes = (src, kind) => typeof src === "string" && src.slice(0, kind.length + 6).toLowerCase() === `data:${kind}/`;
  // The reference to emit when it is remote, or null: `{ ...block, src }` only when the spelling changes.
  const remoteBlock = (block, remote) => (remote === block.src ? block : { ...block, src: remote });
  // Saved views of a web page (live-page-captures.mjs): the talk's saved-view folder is listed once;
  // each record file is read through the same containment as every other file here, and only within
  // the same limits the writer keeps (record size, count), so whatever the writer wrote is read and
  // anything out of shape is skipped (with a warning), never repaired. Each picture path must be
  // exactly the writer's own `assets/live-page-captures/<hex>.jpg` before it is resolved, and is
  // inlined as a data: URI (output kind (i)), so previews, exports and offline handouts carry it.
  // Only the public fields go further.
  // Read once, as one promise every slide awaits: slides are visited concurrently, and a second slide
  // must wait for the first read, never see it half done (two embeds with saved views crashed the
  // compile, and an embed on the compatibility listing lost its views; review fix e3b41fd1).
  let capturesRecordRead;
  const readCapturesRecord = (slideId) => (capturesRecordRead ??= (async () => {
      let names = [];
      try { names = (await (containment.list ? containment.list(join(sourceDir, LIVE_PAGE_CAPTURES_DIR)) : readdir(join(sourceDir, LIVE_PAGE_CAPTURES_DIR)))).filter(isCaptureEntryName).sort(); } catch { names = []; }
      const entries = [];
      let skipped = 0;
      for (const name of names.slice(0, MAX_CAPTURES_TOTAL * 2)) {
        const found = await containment.reference(sourceDir, `${LIVE_PAGE_CAPTURES_DIR}/${name}`);
        let entry = null;
        if (found.ok) {
          try {
            const info = await stat(found.path);
            entry = info.size <= MAX_CAPTURE_ENTRY_BYTES ? parseCaptureEntry(await readFile(found.path, "utf8"), name) : null;
          } catch { entry = null; }
        }
        if (entry) entries.push({ ...entry, name }); else skipped++;
      }
      if (skipped || names.length > MAX_CAPTURES_TOTAL * 2) model.warnings.push(`live-page-captures-unreadable:${slideId}:${LIVE_PAGE_CAPTURES_DIR}`);
      return galleryFromEntries(entries);
    })());
  const savedViewsOf = async (url, slideId, markup, managed) => {
    const capturesRecord = await readCapturesRecord(slideId);
    // The embed's own {capture} lines are the gallery when it has any (live-page-capture-markup.mjs),
    // each dated from its record. With the marker line and no {capture} line: none (the last line
    // deleted stays deleted). With neither: the views recorded for its address before the markup.
    // The outline alone says which: a record never does (review 2026-10-27, P2). A {capture} path
    // that is not a capture writer's picture is never resolved.
    let chosen;
    if (Array.isArray(markup) && markup.length) {
      const byImage = new Map();
      for (const list of Object.values(capturesRecord.pages)) for (const c of list) if (!byImage.has(c.image)) byImage.set(c.image, c);
      chosen = [];
      for (const ref of markup) {
        if (!isCaptureImagePath(ref.src)) { model.warnings.push(`capture-not-a-saved-view:${slideId}:${containment.label(String(ref.src))}`); continue; }
        const rec = byImage.get(ref.src);
        chosen.push({ image: ref.src, capturedAt: rec ? rec.capturedAt : "", ...(rec && rec.mode === "page" ? { mode: "page" } : {}) });
      }
    } else {
      chosen = managed ? [] : earlierCapturesFor(capturesRecord, url);
    }
    const views = [];
    for (const view of chosen) {
      if (!isCaptureImagePath(view.image)) continue;
      const found = await containment.reference(sourceDir, view.image);
      if (!found.ok) { model.warnings.push(`missing-asset:${slideId}:${view.image}`); continue; }
      try {
        const inlined = await inlineDataUri(found.path, "image/jpeg");
        views.push({ src: inlined.uri, capturedAt: view.capturedAt, ...(view.mode === "page" ? { mode: "page" } : {}), ...(inlined.dims || {}) });
      } catch { model.warnings.push(`missing-asset:${slideId}:${view.image}`); }
    }
    return views;
  };
  // An embedded local page is a whole document that runs inside the slide. Its own references are
  // addresses the compiler did not resolve, so the page is given a policy, as the first thing in the
  // document, that lets it load inline, data:, blob: and http(s) content and nothing local: no
  // `file:` URL and no path relative to the talk's folder (no 'self': a srcdoc frame's own origin
  // is the folder the deck was opened from). It goes directly after a leading doctype, else at the
  // very start, so nothing the page's author writes can come before it or comment it out.
  // The policy is the first element of the lead embed-frame.mjs writes there (policy, referrer,
  // `about:srcdoc` base, the agent script).
  const withEmbedPolicy = (html) => withEmbedLead(html, EMBED_PAGE_POLICY_META);
  let widgetRoot;
  async function bundleWidget(source, location, slideId, svg = false) {
    const folder = await (widgetRoot ??= realpath(sourceDir).then((path) => ({
      lexical: resolve(sourceDir) + sep, real: path + sep
    }), () => null));
    const reserve = svg ? Buffer.byteLength(source) : 0;
    if (!folder || Buffer.byteLength(source) > WIDGET_MAX_BYTES) {
      return { text: source, omitted: false, charged: budget.spendWidget(0, reserve) };
    }
    const growthFactor = svg ? 4 / 3 : 1;
    const attempt = async (allowance) => {
      const skipped = new Set();
      const missing = new Set();
      const text = await inlineWidgetDependencies(source, location, containment, folder, {
        maxBytes: Math.floor(allowance / growthFactor),
        allowsMedia: (size, mime) => !(budget.publishVideo && mime.startsWith("video/")) && budget.allowsWidgetMedia(size),
        warn: (ref) => missing.add(containment.label(ref)),
        omit: (ref) => skipped.add(containment.label(ref)),
      });
      return { text, skipped, missing };
    };
    const growth = (text) => Math.max(0, Math.ceil((Buffer.byteLength(text) - Buffer.byteLength(source)) * growthFactor));
    let result = await attempt(budget.widgetAllowance(reserve));
    // Two widgets on one slide can finish together. Claim against the current budget before returning
    // either document; a losing attempt retries with the remaining allowance, then strips its deps.
    let charged = budget.spendWidget(growth(result.text), reserve);
    if (!charged) {
      result = await attempt(budget.widgetAllowance(reserve));
      charged = budget.spendWidget(growth(result.text), reserve);
      if (!charged) {
        result = await attempt(0);
        charged = budget.spendWidget(0, reserve);
      }
    }
    for (const ref of result.missing) model.warnings.push(`missing-widget-dependency:${slideId}:${ref}`);
    for (const ref of result.skipped) model.warnings.push(`widget-media-omitted:${slideId}:${ref}`);
    return { text: result.text, omitted: result.skipped.size > 0, charged };
  }
  // Every block that has been through the visitor (pass 2 below skips these).
  const finished = new WeakSet();
  const imageCounts = budget.publishImage ? Object.create(null) : null;
  async function visitBlock(block, slideId) {
    const out = await visitOne(block, slideId);
    if (out && typeof out === "object") finished.add(out);
    if (imageCounts && block?.type === "image") {
      const count = imageCounts[slideId] ??= { total: 0, included: 0 };
      count.total++;
      if (out?.src) count.included++;
    }
    return out;
  }
  async function visitOne(block, slideId) {
    if (!block || typeof block !== "object") return block;
    if (block.type === "title-poster" && block.data?.logo) {
      const logo = String(block.data.logo);
      if (carriesOwnBytes(logo, "image")) return block;
      const remoteLogo = remoteReferenceUrl(logo);
      if (remoteLogo) return remoteLogo === block.data.logo ? block : { ...block, data: { ...block.data, logo: remoteLogo } };
      const found = await resolveAsset(logo);
      if (found?.outside) {
        refuse(slideId, logo);
        return { ...block, data: { ...block.data, logo: "" } };
      }
      const mime = found ? MIME_TYPES.get(extname(found.lexical).toLowerCase()) : null;
      if (!found) {
        model.warnings.push(`missing-image:${slideId}:${containment.label(logo)}`);
        return { ...block, data: { ...block.data, logo: "" } };
      }
      if (!mime) {
        model.warnings.push(`unknown-image-type:${slideId}:${containment.label(logo)}`);
        return { ...block, data: { ...block.data, logo: "" } };
      }
      try {
        if (budget.publishImage) {
          const info = await stat(found.real);
          if (info.size > budget.imageInlineLimitBytes || !budget.allowsImage(info.size)) {
            const { src } = await stageImage(found.real, mime, info, logo, slideId);
            return { ...block, data: { ...block.data, logo: src } };
          }
          budget.spend(info.size);
        }
        const { uri } = await inlineDataUri(found.real, mime);
        return { ...block, data: { ...block.data, logo: uri } };
      } catch {
        model.warnings.push(`missing-image:${slideId}:${containment.label(logo)}`);
        return { ...block, data: { ...block.data, logo: "" } };
      }
    }
    if (block.type === "image") {
      if (carriesOwnBytes(block.src, "image")) return block;
      const remote = remoteReferenceUrl(block.src);
      if (remote) return remoteBlock(block, remote);
      const written = String(block.src ?? "");
      const found = await resolveAsset(written);
      if (found?.outside) {
        refuse(slideId, written);
        return unresolvedBlock(block);
      }
      // A file that is not there keeps the old answers: its written extension still decides between
      // "unknown image type" and "missing image". Nothing is opened for it.
      const mime = MIME_TYPES.get(extname(found ? found.lexical : resolve(sourceDir, written)).toLowerCase());
      if (mime && !found) {
        model.warnings.push(`missing-image:${slideId}:${containment.label(written)}`);
        return unresolvedBlock(block);
      }
      const absolute = found?.real;
      if (mime) {
        const info = budget.bounded || budget.publishImage ? await stat(absolute).catch(() => null) : null;
        const assetOnly = async () => {
          if (budget.publishImage) {
            const image = await stageImage(absolute, mime, info, written, slideId);
            return image.src ? { ...block, ...image } : unresolvedBlock(block);
          }
          const name = uniqueName(written);
          collected.push({ absolute, name });
          model.warnings.push(`media-budget-exhausted:${slideId}:${basename(written)}`);
          return { ...block, src: `assets/${name}`, assetOnly: true };
        };
        // Test before the read to skip work, then check again when claiming the bytes. Other
        // media on the same slide may have claimed some of the budget while this read was pending.
        if (info && (info.size > budget.imageInlineLimitBytes || !budget.allowsImage(info.size))) return assetOnly();
        try {
          // The bytes are inlined VERBATIM — base64 of the exact file, never re-encoded. The
          // dimensions are read from the same buffer purely to cap display size at 1x.
          if (mime === "image/svg+xml" && (info ?? await stat(absolute)).size <= WIDGET_MAX_BYTES) {
            const raw = await readFile(absolute);
            const source = raw.toString("utf8");
            const bundled = await bundleWidget(source, found.lexical, slideId, true);
            if (!bundled.charged) return assetOnly();
            const bytes = bundled.text === source ? raw : Buffer.from(bundled.text);
            return { ...block, src: `data:${mime};base64,${bytes.toString("base64")}`, widgetMediaOmitted: bundled.omitted };
          }
          // Reserve before awaiting reads so a gallery of large images cannot exceed the deck budget
          // by the number of images it contains. Non-publication exports keep their existing rules.
          const reserved = budget.publishImage && info ? info.size : 0;
          if (reserved) budget.spend(reserved);
          const { uri, dims, size } = await inlineDataUri(absolute, mime);
          if (!budget.allowsImage(Math.max(0, size - reserved))) return assetOnly();
          budget.spend(Math.max(0, size - reserved));
          return { ...block, src: uri, ...(dims || {}) };
        } catch {
          model.warnings.push(`missing-image:${slideId}:${containment.label(written)}`);
          return unresolvedBlock(block);
        }
      }
      model.warnings.push(`unknown-image-type:${slideId}:${containment.label(written)}`);
      return unresolvedBlock(block);
    }
    if (block.type === "video") {
      if (carriesOwnBytes(block.src, "video")) {
        if (!budget.publishVideo) return block;
        model.warnings.push(`publish-media-poster:${slideId}:Embedded video`);
        return { ...block, src: "", poster: REFUSED_VIDEO_POSTER, publishedVideo: true };
      }
      const remote = remoteReferenceUrl(block.src);
      if (remote) {
        model.warnings.push(`remote-video:${slideId}`);
        return remoteBlock(block, remote);
      }
      block = { ...block, src: String(block.src ?? "") };
      const found = await resolveAsset(block.src);
      if (found?.outside) {
        refuse(slideId, block.src);
        return unresolvedBlock(block);
      }
      const missing = () => {
        model.warnings.push(`missing-asset:${slideId}:${containment.label(block.src)}`);
        return unresolvedBlock(block);
      };
      if (!found) return missing();
      const absolute = found.real;
      const info = await stat(absolute).catch(() => null);
      if (!info) return missing();
      // videoRef: the reference as authored, kept on the <video> (data-video-ref) so a recording can name the original file.
      const out = { ...block, videoName: referenceFileName(block.src), videoRef: block.src };
      // Poster: a sibling image with the same stem (talk.mp4 → talk.png/.jpg/.jpeg/.webp),
      // inlined as a data URI — shown before play, and standing in for the video in share
      // exports when the file itself is too big to inline.
      for (const ext of [".png", ".jpg", ".jpeg", ".webp"]) {
        // The poster is a second file the talk names (by the video's own name), so it is checked
        // like any other: a `talk.png` that is a link to a picture elsewhere is not a poster.
        const posterFile = await containment.file(found.lexical.slice(0, -extname(found.lexical).length) + ext);
        if (!posterFile.ok) continue;
        try {
          if (budget.publishImage) {
            const info = await stat(posterFile.path);
            if (info.size > budget.imageInlineLimitBytes || !budget.allowsImage(info.size)) {
              const { src, ...dims } = await stageImage(posterFile.path, MIME_TYPES.get(ext), info, referenceFileName(posterFile.path), slideId);
              out.poster = src;
              Object.assign(out, dims);
              if (out.poster) break;
              continue;
            }
            budget.spend(info.size);
          }
          const poster = await inlineDataUri(posterFile.path, MIME_TYPES.get(ext));
          out.poster = poster.uri;
          // Ticket 15: a video container does not expose dimensions at compile time, but its
          // sibling poster normally has the same frame. Reuse the image-header dimensions already
          // read for the poster so a mixed-media row need not fall back to the flagged 16:9 guess.
          if (poster.dims) Object.assign(out, poster.dims);
          break;
        } catch { /* no poster with this ext */ }
      }
      const mime = VIDEO_MIME_TYPES.get(extname(found.lexical).toLowerCase()) || "video/mp4";
      if (budget.publishVideo) {
        try {
          const src = await budget.publishVideo(absolute, mime, info);
          // The source reference may be an absolute pooled path. Only the staged URL travels.
          return { ...out, videoRef: undefined, src, publishedVideo: true };
        } catch {
          model.warnings.push(`publish-media-poster:${slideId}:${out.videoName}`);
          return { ...out, videoRef: undefined, src: "", poster: out.poster || REFUSED_VIDEO_POSTER, publishedVideo: true };
        }
      }
      if (budget.allowsVideo(info.size)) {
        const inlined = await inlineDataUri(absolute, mime).catch(() => null);
        if (!inlined) return missing();
        if (budget.allowsVideo(inlined.size)) {
          budget.spend(inlined.size);
          return { ...out, src: inlined.uri };
        }
      }
      const name = uniqueName(block.src);
      collected.push({ absolute, name });
      model.warnings.push(`video-asset-only:${slideId}:${out.videoName} (${Math.round(info.size / 1024 / 1024)}MB > inline limit; share exports show the poster)`);
      if (budget.largeMediaMode === "poster" && !out.poster) out.poster = REFUSED_VIDEO_POSTER;
      return { ...out, src: `assets/${name}`, assetOnly: true };
    }
    if (block.type === "audio") {
      if (carriesOwnBytes(block.src, "audio")) return block;
      const remote = remoteReferenceUrl(block.src);
      if (remote) {
        model.warnings.push(`remote-audio:${slideId}`);
        return remoteBlock(block, remote);
      }
      block = { ...block, src: String(block.src ?? "") };
      // The chip is named from its file when it has no title; an emptied address keeps that name (text only).
      const unresolvedAudioName = referenceFileName(block.src.split(/[?#]/)[0]);
      // Audio follows the video rule exactly (ticket 04): inline when it fits the per-file limit and
      // the deck budget, else an asset beside the page with a warning. A missing file warns the same
      // way a missing video does.
      const found = await resolveAsset(block.src);
      if (found?.outside) {
        refuse(slideId, block.src);
        return unresolvedBlock({ ...block, audioName: unresolvedAudioName });
      }
      const missing = () => {
        model.warnings.push(`missing-asset:${slideId}:${containment.label(block.src)}`);
        return unresolvedBlock({ ...block, audioName: unresolvedAudioName });
      };
      if (!found) return missing();
      const absolute = found.real;
      const info = await stat(absolute).catch(() => null);
      if (!info) return missing();
      const out = { ...block, audioName: basename(block.src.split(/[?#]/)[0]) };
      if (budget.allowsVideo(info.size)) {
        const inlined = await inlineDataUri(absolute, AUDIO_MIME_TYPES.get(extname(found.lexical).toLowerCase()) || "audio/mpeg").catch(() => null);
        if (!inlined) return missing();
        if (budget.allowsVideo(inlined.size)) {
          budget.spend(inlined.size);
          return { ...out, src: inlined.uri };
        }
      }
      const name = uniqueName(block.src);
      collected.push({ absolute, name });
      model.warnings.push(`audio-asset-only:${slideId}:${out.audioName} (${Math.round(info.size / 1024 / 1024)}MB > inline limit; share exports show a static label)`);
      return { ...out, src: `assets/${name}`, assetOnly: true };
    }
    if (block.type === "embed") {
      const remote = remoteReferenceUrl(block.src);
      if (remote) {
        model.warnings.push(`remote-embed:${slideId}`);
        const savedViews = await savedViewsOf(remote, slideId, block.captures, block.capturesManaged === true);
        const { captures: _markup, capturesManaged: _managed, ...rest } = block;
        const out = remoteBlock(rest, remote);
        return savedViews.length ? { ...out, savedViews } : out;
      }
      block = { ...block, src: String(block.src ?? "") };
      const found = await resolveAsset(block.src);
      if (found?.outside) {
        refuse(slideId, block.src);
        return { ...block, src: shownName(block.src), missing: true };
      }
      if (!found) {
        model.warnings.push(`missing-asset:${slideId}:${containment.label(block.src)}`);
        return { ...block, src: shownName(block.src), missing: true };
      }
      const absolute = found.real;
      // Self-contained: the HTML document is inlined into the slide. No external file, no copy
      // step — survives Present (even from tmpdir), build, and a shared standalone file. The frame
      // that will hold it is sandboxed with an opaque origin (ticket 11; embed-frame.mjs).
      const page = await readFile(absolute, "utf8").catch(() => null);
      if (page === null) {
        model.warnings.push(`missing-asset:${slideId}:${containment.label(block.src)}`);
        return { ...block, src: shownName(block.src), missing: true };
      }
      const bundled = await bundleWidget(page, found.lexical, slideId);
      const srcdoc = withEmbedPolicy(bundled.text);
      const pageTitle = embedPageTitle(page);
      return { ...block, srcdoc, ...(bundled.omitted ? { widgetMediaOmitted: true } : {}), ...(pageTitle ? { pageTitle } : {}), shownName: shownName(block.src) };
    }
    if (block.type === "image-claim") return { ...block, image: await visitBlock(block.image, slideId) };
    if (block.type === "cta-screenshots") {
      return { ...block, images: await Promise.all((block.images || []).map((img) => visitBlock(img, slideId))) };
    }
    if (block.type === "cards") {
      return { ...block, cards: await Promise.all(block.cards.map(async (card) => ({ ...card, blocks: await Promise.all(card.blocks.map((b) => visitBlock(b, slideId))) }))) };
    }
    // PPT-replication batch (2026-06-11): composed blocks that carry media must surface it to
    // this visitor or their images are never copied/inlined (the smoke-test 404 bug).
    if (block.type === "image-quote" && block.image) {
      return { ...block, image: await visitBlock(block.image, slideId) };
    }
    if (block.type === "image-grid") {
      return { ...block, cells: await Promise.all((block.cells || []).map(async (cell) => ({ ...cell, blocks: await Promise.all((cell.blocks || []).map((b) => visitBlock(b, slideId))) }))) };
    }
    return block;
  }
  for (const slide of model.slides) {
    if (Array.isArray(slide.blocks)) {
      slide.blocks = await Promise.all(slide.blocks.map((b) => visitBlock(b, slide.id)));
    }
    // ADR-0022 CAROUSEL: a carousel's media (image/video/embed) lives on its SUB-SLIDES
    // (`slide.carousel[].blocks`), never on `slide.blocks`. Missing them here left carousel
    // media as a raw relative `assets/…` src in the self-contained fullHtml, so it 404'd from
    // any non-source directory. Thumbnails load fullHtml from a tmpdir temp file: the image
    // never decoded → settle's "don't cache incomplete" guard skipped the MAIN capture → the
    // card 404'd to the title-only schematic (and the version filmstrip went blank the same way).
    // Walk every sub-slide's blocks through the SAME visitor so their media inlines/collects too.
    if (Array.isArray(slide.carousel)) {
      for (const sub of slide.carousel) {
        if (sub && Array.isArray(sub.blocks)) {
          sub.blocks = await Promise.all(sub.blocks.map((b) => visitBlock(b, slide.id)));
        }
      }
    }
  }
  // PASS 2 — nothing is left as written. The visitor above knows the shapes that carry media today;
  // a block nested in a shape it does not know (a new layout, a field other than `blocks`) would
  // otherwise reach the page with its reference as the author wrote it. So every slide is walked
  // whole, and any image, video, audio, embed or title poster that has not been through the visitor
  // goes through it now: the output property does not depend on the visitor's list being complete.
  const MEDIA_TYPES = new Set(["image", "video", "audio", "embed", "title-poster"]);
  const swept = new WeakSet();
  async function sweep(value, slideId, depth) {
    if (!value || typeof value !== "object" || depth > 40) return value;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) value[i] = await sweep(value[i], slideId, depth + 1);
      return value;
    }
    if (finished.has(value)) {
      // Already resolved; what it holds (a card's blocks, a claim's image) was resolved with it.
      if (MEDIA_TYPES.has(value.type)) return value;
    } else if (MEDIA_TYPES.has(value.type)) {
      return visitBlock(value, slideId);
    }
    if (swept.has(value)) return value; // an object reachable twice (or a cycle) is walked once
    swept.add(value);
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (child && typeof child === "object") value[key] = await sweep(child, slideId, depth + 1);
    }
    return value;
  }
  for (const slide of model.slides) await sweep(slide, slide.id, 0);
  if (imageCounts) model.imageCounts = imageCounts;
  return collected;
}

// Inject each slide's own Markdown into its speaker notes (demo/showcase only, via
// --notes-from-source). Splits the body at level-2/3 headings (#### stays within its slide) and
// appends a `:::notes` block to each slide carrying that slide's verbatim Markdown in a fenced
// block — so opening the notes shows exactly the source that produced the slide. Merges into an
// existing :::notes block (the adapter allows one fence per slide). The wrapper is one backtick
// longer than the longest backtick run opening a line of the slide's text (at least four), so any
// fence inside it -- ``` code, or a ````md wrapper from an earlier run -- can never close it early.
export function notesWrapperFence(text) {
  let longest = 0;
  for (const line of String(text).split("\n")) {
    const run = line.match(/^[ \t]*(`+)/);
    if (run && run[1].length > longest) longest = run[1].length;
  }
  return "`".repeat(Math.max(4, longest + 1));
}

export function injectPerSlideNotes(markdown) {
  const fm = (markdown.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/) || [""])[0];
  const body = markdown.slice(fm.length);
  const isBoundary = (l) => /^(##|###)\s/.test(l);
  const chunks = [];
  let cur = null;
  // A `##`/`###` line inside a fence (a code sample, or a wrapper an earlier run wrote into the
  // notes) is text, not a slide boundary -- the tree parse reads it the same way.
  let fenceOpening = null;
  for (const l of body.split("\n")) {
    let boundary = false;
    if (fenceOpening) {
      if (isMarkdownFenceClosingLine(l, fenceOpening)) fenceOpening = null;
    } else {
      const open = parseMarkdownFenceOpeningLine(l);
      if (open) fenceOpening = open;
      else boundary = isBoundary(l);
    }
    if (boundary) { if (cur) chunks.push(cur); cur = [l]; }
    else if (cur) cur.push(l);
    else chunks.push([l]); // preamble before the first heading — kept verbatim
  }
  if (cur) chunks.push(cur);
  const noteRe = /\n?:::notes\r?\n([\s\S]*?)\r?\n:::[ \t]*\n?/;
  const out = chunks.map((chunk) => {
    if (!isBoundary(chunk[0])) return chunk.join("\n");
    const text = chunk.join("\n");
    const m = text.match(noteRe);
    const existing = m ? m[1].replace(/\s+$/, "") : "";
    const slideSource = (m ? text.replace(noteRe, "\n") : text).replace(/\s+$/, "");
    const fence = notesWrapperFence(slideSource);
    const noteBody = [existing, existing ? "" : null, "**Markdown for this slide:**", `${fence}md`, slideSource, fence]
      .filter((x) => x !== null).join("\n");
    return `${slideSource}\n\n:::notes\n${noteBody}\n:::\n`;
  });
  return fm + out.join("\n");
}

// `defaults` (optional 5th arg, Task 3): { warnAtMinutes, urgentAtMinutes } — the Settings global
// default for the presenter clock's amber/dark-amber thresholds. Main threads in the resolved
// config value; a frontmatter `warn-at:`/`urgent-at:` on the deck still wins over it. Every existing
// call site omits this arg and gets the compiler's own 5/1 fallback, so this is purely additive.
export async function prepareSource(sourcePath, sourceText, explicitTitle, sourceStat, defaults, options = {}) {
  const model = await prepareSourceModel(sourcePath, sourceText, explicitTitle, sourceStat, defaults, options);
  // The authored [Video:] reference (data-video-ref, block.videoRef) can be an absolute local path.
  // It is for the local presenter window's recording only: every other compile (strip, share,
  // handout, audience, publish, backup, export) is stripped here, at the one seam they all share.
  return options?.presenterClipRefs === true ? model : withoutVideoRefs(model);
}

// Removes the authored video reference from a freshly built model, in place: the attribute in any
// html string, and the videoRef field of any block. Buffers and other binary values are left alone.
export function withoutVideoRefs(root) {
  const attr = /\sdata-video-ref="[^"]*"/g;
  const seen = new Set();
  const walk = (value) => {
    if (!value || typeof value !== "object" || seen.has(value) || ArrayBuffer.isView(value)) return;
    seen.add(value);
    const keys = Array.isArray(value) ? value.keys() : Object.keys(value);
    for (const key of keys) {
      if (key === "videoRef" && !Array.isArray(value)) { delete value[key]; continue; }
      const item = value[key];
      if (typeof item === "string") {
        if (item.includes("data-video-ref")) value[key] = item.replace(attr, "");
      } else walk(item);
    }
  };
  walk(root);
  return root;
}

const AUTHORING_BLOCKS = new Set([
  "paragraph", "claim", "list", "feature-list", "table", "image", "stats",
  "quote", "contrast", "tiles", "cards", "timeline", "chart"
]);
const AUTHORING_LAYOUTS = new Set([
  "list", "iconrow", "table", "text", "statement", "media", "copy-visual", "stats",
  "quote", "contrast", "columns", "grid", "cards", "timeline", "chart"
]);
const ILLUSTRATION_BLOCKS = new Set(["paragraph", "claim", "list", "feature-list", "title-poster"]);

async function prepareAuthoringSlide(model, sourcePath, target, options) {
  const byId = model.slides.findIndex(slide => slide.id === target.slideId);
  const index = byId >= 0 ? byId : target.headingLine == null ? -1
    : model.slides.findIndex(slide => slide.sourceLine === target.headingLine);
  const slide = model.slides[index];
  const illustration = target.illustration === true && slide &&
    ["title", "list", "statement"].includes(slide.layout) && slide.blocks.every(block => ILLUSTRATION_BLOCKS.has(block.type));
  if (!slide || !slide.sourceLine || (!illustration && !AUTHORING_LAYOUTS.has(slide.layout)) || slide.html || slide.carousel ||
      slide.containerMode || slide.poll || slide.preparesFor || slide.mode === "reveal" || slide.mode === "focus" ||
      slide.imageSteps || slide.emphasisSteps || slide.countdownSeconds ||
      (!illustration && !slide.blocks.every(block => AUTHORING_BLOCKS.has(block.type)))) return null;

  // Containers, transitions and generated continuation pictures can depend on other slides'
  // DOM. Simple authored beats can use exactly the same art in a one-slide document.
  const beats = model.beats.filter(beat => beat.slideId === slide.id);
  if (beats.length !== 1 || beats[0].kind !== "slide" || Object.keys(beats[0]).length !== 2) return null;
  if (model.slides.some(other => other !== slide && other.sourceLine === slide.sourceLine)) return null;

  const sourceDir = dirname(resolve(sourcePath));
  const containment = createAssetContainment(options.allowedAssetRoots ?? [sourceDir]);
  await inlineAndCollectAssets({ slides: [slide], warnings: model.warnings }, sourceDir, createMediaInlineBudget(options), containment);
  options.authoringSignal?.throwIfAborted();
  const fullHtml = await buildDeckHtmlFromModel(model, index, illustration);
  return fullHtml === null ? null : {
    slideId: slide.id,
    fullHtml,
    ...(target.thumbnail ? { slides: [slide], warnings: model.warnings } : {})
  };
}

async function prepareSourceModel(sourcePath, sourceText, explicitTitle, sourceStat, defaults, options = {}) {
  const fallbackTitle = explicitTitle || basename(sourcePath, extname(sourcePath));
  const extension = extname(sourcePath).toLowerCase();
  if (options.authoringSlide && (sourceStat?.isDirectory() || ![".md", ".markdown"].includes(extension))) return null;
  if (sourceStat?.isDirectory()) {
    const projectRoots = Array.isArray(options?.allowedAssetRoots) ? options.allowedAssetRoots : [resolve(sourcePath)];
    const model = await adaptSourceProject(sourcePath, explicitTitle, createAssetContainment(projectRoots, options.galleryAcquiredAssets));
    const fullHtml = await buildDeckHtmlFromModel(model);
    return { ...model, fullHtml };
  }
  if (extension === ".html" || extension === ".htm") {
    const title = explicitTitle || extractTitle(sourceText, fallbackTitle);
    return {
      title,
      fullHtml: explicitTitle ? updateDeckTitle(sourceText, title) : sourceText,
      sourceType: "static-html",
      adapter: "static-html-v1",
      contentSchemaVersion: null,
      warnings: []
    };
  }
  if (extension === ".md" || extension === ".markdown") {
    // Work-files ticket 25 (run-extras.mjs): a compile for a Run with extra slides (`options.run`). The outline
    // text is not changed for it; the slides are put into the tree by the v2 adapter. An outline that compiles on
    // the legacy path stays on it and never gets them (the Run page says so; the talk's compile is unchanged).
    const run = runCompileOption(options?.run);
    // v2 markers: frontmatter, `####` cards, any heading trailer or Trigger line accepted by the
    // shared parser, or an `[Embed:]`/`[Simulation:]`/`[Video:]` directive. Do not re-state the
    // trigger grammar as a regex here: the old `[a-z]+=[^}]*` discriminator selected the legacy
    // adapter when a value token was followed by another brace group (or used a hyphenated/camel
    // case key). The legacy adapter then discarded section slides and bookends without warnings.
    const lines = sourceText.split(/\r?\n/);
    const hasV2TriggerSyntax = lines.some((line) => {
      const heading = line.match(/^#{1,6}\s+(.+)$/);
      if (heading) return parseHeadingAttrs(heading[1]).title !== heading[1].trim();
      return parseTriggerLine(line) !== null;
    });
    const isV2 = /^---\r?\n[\s\S]*?\r?\n---/.test(sourceText)
      || /^####\s/m.test(sourceText)
      || hasV2TriggerSyntax
      || lines.some(readVideoMarker)
      || /^\[(Embed|Simulation|Video):/mi.test(sourceText)
      || pollDirectivesFor(sourceText.split(/\r?\n/)).directives.length > 0;
    const model = isV2 ? adaptMarkdownOutlineV2(sourceText, fallbackTitle, defaults, run) : adaptMarkdownOutline(sourceText, fallbackTitle);
    if (explicitTitle) model.title = explicitTitle;
    if (options.authoringSlide) return isV2 ? prepareAuthoringSlide(model, sourcePath, options.authoringSlide, options) : null;
    // v1 (legacy, no frontmatter support) never sets warnAtMinutes/urgentAtMinutes itself — but the
    // Settings global default should still apply to it, so apply defaults here rather than leaving
    // v1 decks stuck on the hardcoded 5/1 fallback in buildDeckHtmlFromModel.
    if (!isV2) {
      const warnAtMinutes = Number(defaults?.warnAtMinutes ?? 5);
      model.warnAtMinutes = warnAtMinutes;
      model.urgentAtMinutes = Math.min(Number(defaults?.urgentAtMinutes ?? 1), warnAtMinutes);
    }
    // Icon-gap detection: scan feature lists for brand-like unmatched tokens.
    // Only runs for v2 (v1 does not use feature lists with brand detection).
    if (isV2) {
      // Automatic icon styling requires an authored pin. Semantic matching alone leaves a
      // suggestion. `icon-suggested:<slide-id>` flags a plain list the compiler
      // thinks could carry icons (add `{iconlist}`/`{logolist}` to opt in). Lists the author
      // already styled (`{numbered}`/`{iconlist}`/…) are skipped.
      for (const hint of collectIconSuggestions(model.slides)) {
        model.warnings.push(hint);
      }
      // icon-gap / icon-semantic-needed remain as resolution hints for the OPT-IN icon path: if
      // an author turns on `{iconlist}`, these say which items still need a curated icon. They no
      // longer imply a list silently renders plain.
      const gapTerms = collectIconGapTerms(model.slides);
      for (const term of gapTerms) {
        model.warnings.push(`icon-gap:${term}`);
      }
      for (const warn of collectSemanticIconNeeds(model.slides)) {
        model.warnings.push(warn);
      }
      // ALL-FAIL: an author forced {iconlist}/{iconrow} but not one item resolved to a glyph —
      // the list silently rendered plain. High-signal, per-slide; TalkWeaver surfaces it as a badge.
      for (const warn of collectIconlistNoIcons(model.slides)) {
        model.warnings.push(warn);
      }
      // ADR-0039 / 0.41 ticket 08: a compare or contrast row no icon could be found for still renders;
      // `vs-row-no-icon:<slide-id>:<count>` tells the author which slide to give icons.
      for (const warn of collectVsRowsWithoutIcon(model.slides)) {
        model.warnings.push(warn);
      }
    }
    // Both compilation modes key the pre-inline model and the referenced file bytes. Inlining
    // changes src and adds dimensions, but those representation details cannot change identity.
    // ADR-0036: the folders this talk's media may be read from come from the caller (the app passes
    // the talk's vault). With none given, the talk's own folder is the only one.
    const sourceDir = dirname(resolve(sourcePath));
    const containment = createAssetContainment(Array.isArray(options?.allowedAssetRoots) ? options.allowedAssetRoots : [sourceDir], options.galleryAcquiredAssets);
    if (options.publicationPreflight) return { publicationFiles: await checkPublicationFiles(model, sourceDir, containment) };
    model.pictureKeys = await pictureKeysForModel(model, sourceDir, containment);
    await addPictureText(model, sourceDir, containment, options?.pictureText);
    // Projections-only (search index / cross-talk search): buildPerSlideProjections reads model.slides
    // ONLY — never fullHtml or assets. Skip media inlining + the full-HTML build so warming or
    // searching a large media vault never loads video/image Buffers into the MAIN process. This was
    // the whole-vault-compile that OOM-crashed the browser process (2026-07-20, [[talkweaver-vault-scale]]).
    if (options.projectionsOnly) {
      await readWidgetTitles(model.slides, sourceDir, containment);
      return { ...model, assets: [], fullHtml: "", sourceDir: dirname(resolve(sourcePath)) };
    }
    const assets = await inlineAndCollectAssets(model, sourceDir, createMediaInlineBudget(options), containment);
    const fullHtml = await buildDeckHtmlFromModel(model);
    return { ...model, assets, fullHtml, sourceDir: dirname(resolve(sourcePath)) };
  }
  if (extension === ".json") {
    const json = JSON.parse(sourceText);
    const isLearnWeaver = json.learnweaver_export_version || json.type === "learnweaver-export" || json.source_type === "learnweaver";
    const model = isLearnWeaver ? adaptLearnWeaverExport(json, fallbackTitle) : adaptCanonicalPptJson(json, fallbackTitle);
    if (explicitTitle) model.title = explicitTitle;
    const fullHtml = await buildDeckHtmlFromModel(model);
    return { ...model, fullHtml };
  }
  throw new Error(`Unsupported source type: ${extension || "unknown"}`);
}

// SD-17: collect all http/https links from the audience-visible part of each slide's source.
// Takes the slide array (after flushSlide), dedupes by URL (first-seen order), returns
// [{text, url}]. ftp:// and other schemes are NOT collected. When anchor text equals the URL
// string, the URL itself is used as the display text. The result feeds the Links slide (the
// `links_index: true` auto slide AND an authored `{links}` slide) — an audience surface copied
// into the handout and the venue page.
export function collectDeckLinks(slides) {
  const RE = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  const seen = new Set();
  const result = [];
  for (const slide of slides) {
    // MODEL slides carry their source as `sourceMarkdown` (flushSlide joins the lines); the raw
    // working records carry `sourceLines`. Ticket 10: reading only `sourceLines` meant this always
    // returned [] for a compiled deck, so `links_index: true` emitted no Links slide, ever.
    // A slide that folded its children (columns, compare, cards…) carries the source of what it
    // draws, children included, as scriptSourceMarkdown (model) / scriptSourceLines (record):
    // its own slice stops at the first child, so a link in a drawn child was never listed.
    // The adapter calls this with MODEL slides, so scriptSourceMarkdown is the field that counts.
    const recordLines = Array.isArray(slide.scriptSourceLines) ? slide.scriptSourceLines
      : Array.isArray(slide.sourceLines) ? slide.sourceLines : null;
    const markdown = typeof slide.scriptSourceMarkdown === "string" ? slide.scriptSourceMarkdown
      : typeof slide.sourceMarkdown === "string" ? slide.sourceMarkdown : "";
    const source = recordLines ? recordLines.join("\n") : markdown;
    // That source is the slide's RAW slice: speaker notes and HTML comments included. A link in
    // either must never reach the Links slide (leak found 2026-09-28), so read it through the same
    // audience filter as the slide-script payload (slide-script.mjs → the compiler's own outline
    // parser). Heading lines are kept: a link in a slide title is on the slide.
    const lines = audienceSourceLines(source, { headings: true });
    for (const line of lines) {
      if (readVideoMarker(line)) continue;
      let m;
      RE.lastIndex = 0;
      while ((m = RE.exec(line)) !== null) {
        const text = m[1];
        const url = m[2];
        if (seen.has(url)) continue;
        seen.add(url);
        result.push({ text: text === url ? url : text, url });
      }
    }
  }
  return result;
}

export function assertNoPrivateStrings(label, value) {
  const patterns = [
    /\/Users\/[A-Za-z0-9._-]+/i,
    /Nexus365/i,
    // OneDrive only as a leaked PATH — a path segment (/OneDrive, \OneDrive) or the business
    // cloud-folder form (OneDrive-Tenant / "OneDrive - Tenant"). The bare word is legitimate
    // slide content (e.g. a talk teaching SharePoint/OneDrive) and must not block publishing.
    /[\\/]OneDrive|OneDrive\s*-\s*\w/i,
    /CF_API/i,
    /api[_-]?token/i,
    /account[_-]?id/i,
  ];
  const hit = patterns.find((pattern) => pattern.test(value));
  if (hit) {
    throw new Error(`${label} contains a private-looking string matching ${hit}`);
  }
}
