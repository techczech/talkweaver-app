// HTML comments in an outline (`<!-- … -->`) are author-only: notes, provenance, TODOs, a
// commented-out slide. The compiler blanks them before it recognises any structure, and every
// reader of a slide's raw source that feeds an audience surface must blank them the same way —
// hence one helper (moved out of 08-source-adapters.mjs and slide-script.mjs, 2026-09-28).
//
// The comment's characters are blanked but its NEWLINES are kept, so a line index after blanking
// is still the true source line (the per-slide sourceLine drives editor↔strip sync). A
// commented-out `## …` heading is therefore ignored: its text is gone, its line stays. An
// unclosed `<!--` is left as it is.
// Pure — no node: imports.

/** Replace closed comments in source order. An unmatched opener leaves the suffix untouched. */
export function replaceClosedHtmlComments(text, replace) {
  const source = String(text ?? "");
  const parts = [];
  let cursor = 0;
  for (;;) {
    const start = source.indexOf("<!--", cursor);
    if (start === -1) break;
    const close = source.indexOf("-->", start + 4);
    if (close === -1) break;
    const end = close + 3;
    parts.push(source.slice(cursor, start), replace(source.slice(start, end), start));
    cursor = end;
  }
  if (!parts.length) return source;
  parts.push(source.slice(cursor));
  return parts.join("");
}

export function blankHtmlComments(text) {
  return replaceClosedHtmlComments(text, (comment) => comment.replace(/[^\n]/g, ""));
}
