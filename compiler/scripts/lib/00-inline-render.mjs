import { displayWebAddress } from "./address-display.mjs";
import { escapeHtml } from "./00-html.mjs";
import { keyCapRanges, keyCapsToText, protectInlineSegments, replaceInlineMarks, segmentInlineSource } from "./00-inline-protection.mjs";

// The one rule for which link targets become real hrefs. Every renderer that builds an href
// from outline text (this one, the phone text view in slide-script-render.mjs) calls it; a
// target that fails becomes "#".
export function isSafeLinkUrl(url) {
  return /^(https?|mailto):|^[#./]/i.test(String(url ?? ""));
}

// Bold and italic (`**`/`*`, `__`/`_`) over already-escaped text. Emits only bare <strong>/<em>
// tags around captured text, never an attribute.
export function renderEmphasisEscaped(source) {
  let out = source.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  // Underscore emphasis (__bold__ / _italic_) — common in citations and pasted prose. Matched
  // only at word boundaries so identifiers and URL paths with underscores stay literal.
  out = out.replace(/(^|[^\w`])__(?=\S)([^_]*?\S)__(?!\w)/g, "$1<strong>$2</strong>");
  out = out.replace(/(^|[^\w`])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1<em>$2</em>");
  return out;
}

// A title as plain text, for the places HTML cannot go (the <title> element, meta tags, file names):
// the same inline markers renderInline understands are dropped and their text kept; links keep their
// label. Nothing is escaped here, so the caller escapes for its own context.
export function plainInlineText(text) {
  let out = keyCapsToText(String(text == null ? "" : text));
  out = out.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  out = out.replace(/\[([^\]]+)\]\(\s*[^)\s]+(?:\s+"[^"]*")?\s*\)/g, "$1");
  out = out.replace(/`([^`]+)`/g, "$1");
  out = out.replace(/\*\*([^*]+)\*\*/g, "$1");
  out = out.replace(/\*([^*]+)\*/g, "$1");
  out = out.replace(/(^|[^\w`])__(?=\S)([^_]*?\S)__(?!\w)/g, "$1$2");
  out = out.replace(/(^|[^\w`])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1$2");
  out = out.replace(/==([^=]+)==/g, "$1");
  out = replaceInlineMarks(out, (inner) => inner);
  return out.replace(/\s+/g, " ").trim();
}

// The constant markup of one key cap (ticket 05): a bare <kbd> with one fixed class and escaped
// text, never an attribute taken from the outline. The phone text view uses the same function.
export function keyCapHtml(content) {
  return `<kbd class="key-cap">${escapeHtml(content)}</kbd>`;
}

// Browser-safe extraction of the compiler's inline renderer. Keep compiler and RIVER object
// renderers on this import instead of copying the markdown/escaping grammar into the app.
//
// Keep key caps opaque while rendering the surrounding inline content.
export function renderInline(text, { links = true } = {}) {
  const source = String(text ?? "");
  const caps = keyCapRanges(source);
  if (!caps.length) return renderInlineEscaped(text, links);
  let open = "\u0003";
  while (source.includes(open)) open += "\u0003";
  const close = "\u0004";
  let masked = "";
  let cursor = 0;
  caps.forEach((cap, index) => {
    masked += source.slice(cursor, cap.from) + `${open}${index.toString(36)}${close}`;
    cursor = cap.to;
  });
  masked += source.slice(cursor);
  const token = new RegExp(`${open}([0-9a-z]+)${close}`, "g");
  return renderInlineEscaped(masked, links).replace(token, (hit, index) => {
    const cap = caps[parseInt(index, 36)];
    return cap ? keyCapHtml(cap.content) : hit;
  });
}

/** The visible label of a link. A descriptive label stays as authored. */
export function addressLinkLabel(label, url) {
  const written = displayWebAddress(label);
  if (label === url) return displayWebAddress(url);
  return written === label.trim() ? label : written;
}

function privateResearchLink(label, url) {
  return /^Research:/i.test(label) && /^(?:\.\/)?research\/[^?#]+\.md$/i.test(url);
}

export const NEW_TAB = ' target="_blank" rel="noopener noreferrer"';

/** For text fields that do not otherwise interpret inline Markdown, including SVG labels. */
export function renderLinkedPlainText(text, { links = true } = {}) {
  return segmentInlineSource(String(text ?? ""), { fuzzy: links }).map((segment) => {
    if (segment.kind !== "link" && segment.kind !== "url") return escapeHtml(segment.source);
    if (!isSafeLinkUrl(segment.url)) return escapeHtml(segment.source);
    const label = segment.kind === "link" ? addressLinkLabel(segment.label, segment.url) : displayWebAddress(segment.source);
    if (privateResearchLink(label, segment.url)) return escapeHtml(label);
    return `<a href="${escapeHtml(segment.url)}"${NEW_TAB}>${escapeHtml(label)}</a>`;
  }).join("");
}

function renderInlineEscaped(text, links) {
  const source = String(text ?? "");
  const marks = /==|\+\+|~~/.test(source);
  const linkSyntax = /https?:\/\/|mailto:|\.[a-z]{2}|\]\(/i.test(source);
  const legacyCode = (text) => renderEmphasisEscaped(escapeHtml(text)).replace(/`([^`]+)`/g, "<code>$1</code>");
  if (!marks && (!linkSyntax || !segmentInlineSource(source).some(({ kind }) => kind === "url" || kind === "link"))) {
    return legacyCode(source);
  }
  // Mask URLs, Markdown links and code before processing marks, so emphasis never rewrites
  // a destination and link labels never get nested autolinks.
  const { masked, restore } = protectInlineSegments(source, (segment) => {
    if (segment.kind === "code") return marks ? `<code>${renderEmphasisEscaped(escapeHtml(segment.content))}</code>` : legacyCode(segment.source);
    const { url } = segment;
    const label = segment.kind === "link" ? addressLinkLabel(segment.label, url) : displayWebAddress(segment.source);
    const labelHtml = label !== segment.label || label === displayWebAddress(url)
      ? escapeHtml(label) : renderEmphasisEscaped(escapeHtml(label)).replace(/`([^`]+)`/g, "<code>$1</code>");
    if (!links) return labelHtml;
    if (segment.kind === "link" && privateResearchLink(label, url)) return labelHtml;
    const href = isSafeLinkUrl(url) ? url : "#";
    const title = segment.title ? ` title="${escapeHtml(segment.title)}"` : "";
    return `<a href="${escapeHtml(href)}"${title}${NEW_TAB}>${labelHtml}</a>`;
  });
  return restore(renderEmphasisEscaped(replaceInlineMarks(escapeHtml(masked))));
}
