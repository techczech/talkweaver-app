const MARK_SOURCE = String.raw`(?<![\w=])==(?=\S)([^=\n]*?[^=\s\n])==(?![\w=])`;
// ~~strike~~ and ++underline++ follow the ==mark== rule: the opener is not glued to a word
// character (or another delimiter character) before it, both delimiters hug non-space text, and
// the closer is not glued to a word character after it. The content may hold a lone ~ or +, never
// the doubled delimiter. So `C++`, `i++ and j++`, `a ++ b ++ c` and `~~~` stay literal.
const STRIKE_SOURCE = String.raw`(?<![\w~])~~(?=\S)((?:(?!~~)[^\n])*?[^~\s\n])~~(?![\w~])`;
export const UNDERLINE_SOURCE = String.raw`(?<![\w+])\+\+(?=\S)((?:(?!\+\+)[^\n])*?[^+\s\n])\+\+(?![\w+])`;

/** Passes run in this order; each later pass sees the earlier passes' tags as ordinary text. */
const INLINE_MARKS = [
  { kind: "highlight", source: MARK_SOURCE },
  { kind: "strike", source: STRIKE_SOURCE },
  { kind: "underline", source: UNDERLINE_SOURCE }
];

const MARK_HTML = {
  highlight: (inner) => `<mark class="ink-marker">${inner}</mark>`,
  strike: (inner) => `<s>${inner}</s>`,
  underline: (inner) => `<u>${inner}</u>`
};

function markerRegex() {
  return new RegExp(MARK_SOURCE, "g");
}

export function codeSpanAt(source, from, closeByOpen) {
  if (source[from] !== "`") return null;
  const match = closeByOpen.get(from);
  if (!match) return null;
  return {
    kind: "code",
    from,
    to: match.close + match.runLength,
    source: source.slice(from, match.close + match.runLength),
    content: source.slice(from + match.runLength, match.close)
  };
}

/**
 * Index the next exact closing backtick run for every possible opening position in one pass over
 * each line. An opening may begin inside a longer run (the historical scanner allowed that), but
 * a closer must be an exact maximal run. Clearing at every newline keeps code spans block-local.
 */
export function indexCodeSpanClosers(source) {
  const closeByOpen = new Map();
  let lineRuns = [];

  const indexLine = () => {
    const nextRunByLength = new Map();
    for (let runIndex = lineRuns.length - 1; runIndex >= 0; runIndex -= 1) {
      const run = lineRuns[runIndex];
      for (let offset = 0; offset < run.length; offset += 1) {
        const runLength = run.length - offset;
        const close = nextRunByLength.get(runLength);
        if (close) closeByOpen.set(run.from + offset, { close: close.from, runLength });
      }
      nextRunByLength.set(run.length, run);
    }
    lineRuns = [];
  };

  let cursor = 0;
  while (cursor < source.length) {
    if (source[cursor] === "\n") {
      indexLine();
      cursor += 1;
      continue;
    }
    if (source[cursor] !== "`") {
      cursor += 1;
      continue;
    }
    const from = cursor;
    while (source[cursor] === "`") cursor += 1;
    lineRuns.push({ from, length: cursor - from });
  }
  indexLine();
  return closeByOpen;
}

export function markdownLinkAt(source, from) {
  if (source[from] !== "[") return null;
  const match = source.slice(from).match(
    /^\[([^\]\n]+)\]\(\s*([^\s)\n]+)(?:\s+(?:"([^"\n]*)"|&quot;((?:(?!&quot;)[^\n])*)&quot;))?\s*\)/
  );
  if (!match) return null;
  return {
    kind: "link",
    from,
    to: from + match[0].length,
    source: match[0],
    label: match[1],
    url: match[2],
    title: match[3] ?? match[4]
  };
}

// Kept self-contained for the Markmap runtime. The bare-host allowlist is deliberately
// conservative where a real suffix doubles as prose or a common source-file extension.
export function bareUrlAt(source, from, { escaped = false, fuzzy = true } = {}) {
  const before = source[from - 1] || "";
  if (/[\p{L}\p{N}@.:\/-]/u.test(before)) return null;
  const ch = source[from];
  if (!/[a-z0-9]/i.test(ch ?? "")) return null;
  const rest = source.slice(from);
  const explicit = /^(?:https?:\/\/|mailto:)/i.test(rest);
  if (!explicit && !fuzzy) return null;
  const email = !explicit && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@/i.exec(rest)?.[0];
  const host = explicit ? null : /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}(?!\.[a-zA-Z0-9-])(?=[:/?#.,;!?)\]>"'’”\s*_`]|$)/.exec(rest.slice(email?.length || 0))?.[0];
  if (!explicit && !host) return null;
  if (host && !host.startsWith("www.") &&
      !/\.(?:ac|ai|at|au|be|br|ca|ch|cn|cz|de|dk|ee|es|eu|fi|fr|gr|hk|hu|ie|il|io|is|it|jp|kr|li|lt|lu|lv|me|mx|nl|no|nz|pt|ro|se|sg|sk|tr|tw|ua|uk|us|za|app|art|blog|cloud|com|dev|edu|fyi|gov|info|int|mil|museum|name|net|online|org|site|social|store|tech|travel|wiki|xyz)$/.test(host)) return null;
  let candidate = email ? email + host : host;
  if (explicit) {
    // Previously linked addresses can include a literal quote. The anchor renderer escapes
    // it in both the destination and label. A quote opening a newly recognised link delimits it.
    candidate = rest.match(before === '"' ? /^[^\s<>"`\u0000-\u001f\u007f]+/ : /^[^\s<>`\u0000-\u001f\u007f]+/)?.[0];
  } else if (/^[:/?#]/.test(rest.slice(host.length))) {
    candidate = rest.match(/^[^\s<>"`*\u0000-\u001f\u007f]+/)?.[0];
  }
  let text = candidate || "";
  let quotedWithApostrophe = before === "'";
  for (;;) {
    const trimmed = text.replace(/[.,;:?!’”\]]+$/, "");
    if (escaped && text[trimmed.length] === ";" && /&#?[a-z0-9]+$/i.test(trimmed)) text = trimmed + ";";
    else text = trimmed;
    const last = text.at(-1);
    // Straight apostrophes can end a URL path. Treat one as prose only when an opener
    // precedes the address, and keep any other apostrophes in the destination.
    if (last === ")" && (text.match(/\)/g)?.length ?? 0) > (text.match(/\(/g)?.length ?? 0) ||
        last === '"' && (text.split('"').length - 1) % 2 !== 0 ||
        last === "'" && quotedWithApostrophe) {
      if (last === "'") quotedWithApostrophe = false;
      text = text.slice(0, -1);
      continue;
    }
    const marker = text.match(/(?:\*+|__?|==|~~|\+\+)$/)?.[0];
    if (!marker) break;
    if (marker.startsWith("*")) {
      text = text.slice(0, -marker.length);
      continue;
    }
    const prefix = source.slice(source.lastIndexOf("\n", from - 1) + 1, from);
    const open = prefix.lastIndexOf(marker);
    if (open < 0 || /\s/.test(prefix[open + marker.length] ?? "") ||
        /[\w]/.test(prefix[open - 1] ?? "") || prefix[open - 1] === marker[0]) break;
    text = text.slice(0, -marker.length);
  }
  if (!text || (explicit && !/^(?:https?:\/\/[^/?#]|mailto:[^@\s]+@[^@\s.]+\.[^@\s]+)/i.test(text))) return null;
  const url = explicit ? text : email ? "mailto:" + text : "https://" + text;
  return { kind: "url", from, to: from + text.length, source: text, url };
}

/**
 * Split inline source once, before any renderer pass can inject HTML. Code spans use matching
 * backtick-run lengths; Markdown links protect label, URL, and title; bare URLs are protected
 * because this compiler turns them into anchors too.
 */
export function segmentInlineSource(source, options = {}) {
  const segments = [];
  const codeCloseByOpen = indexCodeSpanClosers(source);
  let textFrom = 0;
  let cursor = 0;

  const pushProtected = (segment) => {
    if (textFrom < segment.from) {
      segments.push({
        kind: "text",
        from: textFrom,
        to: segment.from,
        source: source.slice(textFrom, segment.from)
      });
    }
    segments.push(segment);
    cursor = segment.to;
    textFrom = cursor;
  };

  while (cursor < source.length) {
    const protectedSegment =
      codeSpanAt(source, cursor, codeCloseByOpen)
      ?? markdownLinkAt(source, cursor)
      ?? bareUrlAt(source, cursor, options);
    if (protectedSegment) {
      pushProtected(protectedSegment);
      continue;
    }
    cursor += 1;
  }
  if (textFrom < source.length) {
    segments.push({
      kind: "text",
      from: textFrom,
      to: source.length,
      source: source.slice(textFrom)
    });
  }
  return segments;
}

/**
 * Key caps (onboarding 0.38.1, ticket 05). The ONE inline HTML tag outline text may carry:
 * exactly `<kbd>`, lower case, no attributes, no whitespace inside the tag, and plain-text content
 * (no `<`, `>` or newline, at least one non-space character). Anything else that looks like HTML
 * stays escaped. This pattern is the single definition; the slide renderer (renderInline), the
 * phone text view, plain-text projections and the outline editor all read it from here.
 */
export const KEY_CAP_SOURCE = String.raw`<kbd>((?=[^<>\n]*[^<>\s])[^<>\n]+)</kbd>`;

/** The key cap that starts at `from`, or null. `content` is the raw text between the tags. */
export function keyCapAt(source, from) {
  if (source[from] !== "<" || source[from + 1] !== "k") return null;
  const match = new RegExp(`^${KEY_CAP_SOURCE}`).exec(source.slice(from));
  if (!match) return null;
  return { kind: "kbd", from, to: from + match[0].length, source: match[0], content: match[1] };
}

/**
 * Link syntax of any kind: an inline link or image (`](`), a reference link or definition (`][`,
 * `]:`), an autolink (`<scheme:`), a bare http(s) URL or a `[QR: …]` directive. Deliberately
 * broader than what any renderer turns into an anchor: a false positive only costs the key caps
 * on that run.
 */
const LINK_SYNTAX_RE = /\]\s*[(\[:]|<[A-Za-z][A-Za-z0-9+.-]*:|https?:\/\/|\[QR:/i;

/** Whether an inline run carries link syntax (see LINK_SYNTAX_RE). */
export function hasLinkSyntax(source) {
  const text = String(source ?? "");
  // Keep the existing guard when markup is immediately adjacent to an inferred address.
  return LINK_SYNTAX_RE.test(text) || (text.includes("<kbd>") &&
    segmentInlineSource(text).some(segment => segment.kind === "url" && text.startsWith("<kbd>", segment.to)));
}

/**
 * Every key cap in `source`. A run (the string one renderer call receives: a line, a paragraph,
 * a list item, a title) that carries link syntax gets NO key caps at all: every `<kbd>` on it stays
 * escaped literal text and the run renders exactly as before key caps existed (review round 1,
 * 2026-10-09). So a key cap placeholder never exists on a run where a renderer pass can build an
 * attribute from author text. A `<kbd>` inside a code span is also left as typed, so
 * `` `<kbd>K</kbd>` `` shows the syntax. Offsets are into `source`.
 */
export function keyCapRanges(source) {
  const text = String(source ?? "");
  if (!text.includes("<kbd>")) return [];
  if (hasLinkSyntax(text)) return [];
  const ranges = [];
  for (const segment of segmentInlineSource(text, { fuzzy: false })) {
    if (segment.kind !== "text") continue;
    let cursor = segment.from;
    while (cursor < segment.to) {
      const at = text.indexOf("<kbd>", cursor);
      if (at < 0 || at >= segment.to) break;
      const cap = keyCapAt(text, at);
      if (cap && cap.to <= segment.to) {
        ranges.push(cap);
        cursor = cap.to;
      } else {
        cursor = at + 1;
      }
    }
  }
  return ranges;
}

/** Whether `source` carries at least one key cap in ordinary text. */
export function hasKeyCap(source) {
  return keyCapRanges(source).length > 0;
}

/** Plain text: every key cap replaced by its content (titles, projections, search text). */
export function keyCapsToText(source) {
  const text = String(source ?? "");
  const ranges = keyCapRanges(text);
  if (!ranges.length) return text;
  let out = "";
  let cursor = 0;
  for (const range of ranges) {
    out += text.slice(cursor, range.from) + range.content;
    cursor = range.to;
  }
  return out + text.slice(cursor);
}

/** Apply ==mark== only to a string already known to contain no protected source ranges. */
export function replaceMarkSyntax(text, replacement) {
  return text.replace(markerRegex(), (_match, inner) => replacement(inner));
}

/**
 * Apply ==highlight==, ~~strike~~ and ++underline++ (nesting allowed) to a string already known
 * to contain no protected source ranges. `render(inner, kind)` defaults to the deck's tags:
 * <mark class="ink-marker">, <s>, <u>.
 */
export function replaceInlineMarks(text, render = (inner, kind) => MARK_HTML[kind](inner)) {
  let out = text;
  for (const { kind, source } of INLINE_MARKS) {
    out = out.replace(new RegExp(source, "g"), (_match, inner) => render(inner, kind));
  }
  return out;
}

/**
 * Swap every protected segment (code span, link, bare URL) for an inert token so the mark passes
 * can match across them (`++see [x](u)++`) without ever matching inside them. `restore(text)`
 * puts the segments back, rendered by `renderSegment` (default: their own source).
 */
export function protectInlineSegments(source, renderSegment = (segment) => segment.source, options = {}) {
  const protectedSegments = [];
  let tokenPrefix = "\u0001TW";
  while (source.includes(tokenPrefix)) tokenPrefix += "TW";
  const masked = segmentInlineSource(source, options).map((segment) => {
    if (segment.kind === "text") return segment.source;
    const token = `${tokenPrefix}${protectedSegments.length.toString(36)}\u0002`;
    protectedSegments.push({ token, rendered: renderSegment(segment) });
    return token;
  }).join("");
  const restore = (text) => {
    let out = text;
    for (const { token, rendered } of protectedSegments) out = out.split(token).join(rendered);
    return out;
  };
  return { masked, restore };
}

/** Transform markers in ordinary source while leaving every protected byte unchanged. */
export function transformInlineMarks(source, replacement) {
  const { masked, restore } = protectInlineSegments(source);
  return restore(replaceInlineMarks(masked, replacement));
}

/**
 * Ranges cover only the marker interior; the editor leaves the delimiters undecorated. Each has
 * the mark's `kind`. Protected segments are masked to same-length filler, so offsets stay true to
 * the source and a mark may span a link. Sorted by start, outer before inner.
 */
export function inlineMarkRanges(source) {
  const masked = segmentInlineSource(source)
    .map((segment) => segment.kind === "text" ? segment.source : "\u0001".repeat(segment.source.length))
    .join("");
  const ranges = [];
  for (const { kind, source: pattern } of INLINE_MARKS) {
    const regex = new RegExp(pattern, "g");
    let match;
    while ((match = regex.exec(masked))) {
      const from = match.index + 2;
      ranges.push({ from, to: from + match[1].length, kind });
    }
  }
  return ranges.sort((a, b) => a.from - b.from || b.to - a.to);
}
