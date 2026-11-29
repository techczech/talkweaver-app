import { segmentInlineSource } from "./00-inline-protection.mjs";
import { listItemIconTokenSpanAt } from "./03-markdown-lexer-core.mjs";

const headerModes = new Set(["row", "column", "both", "none"]);

export function tableStyle(attrs = {}) {
  const value = (key) => String(attrs[key] ?? "").trim().toLowerCase();
  const requested = value("headers");
  const oldHeaderOff = value("table-header") === "off";
  // The old “First column leads” preset paired header=off with the accent column.
  // Missing both keys is the default top row; its incidental accent is gone.
  const legacy = oldHeaderOff ? value("table-first-column") === "off" ? "none" : "column" : "row";
  return {
    headers: headerModes.has(requested) ? requested : legacy,
    columnRules: value("table-columns") !== "off",
    rowBands: value("table-bands") === "on",
    blankEmpty: value("empty") === "blank",
  };
}

export function tableHasTopHeader(style) {
  return style.headers === "row" || style.headers === "both";
}

export function splitTableRow(line) {
  return line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/)
    .map(value => value.trim().replace(/\\\|/g, "|").replace(/<br\s*\/?>/gi, "\n"));
}

export function tableColumnAlignment(value, fallback = "left") {
  if (value?.endsWith(":")) return value.startsWith(":") ? "center" : "right";
  return value?.startsWith(":") ? "left" : fallback;
}

export const tableIconKey = /^(?:[\w-]+:)?[\w-]+!?$/i;

// Explicit table tokens work in either syntax. Only list tables inherit the
// list lexer's trailing icon spellings. Shade tokens can follow a legacy icon.
export function tableCellParts(source, resolveLegacyIcon) {
  const tokens = [];
  const masked = source.replace(/(`+)([^]*?)\1|(?<![\\\w/])\{\s*(?:icon\s*=\s*([\w:-]+!?)|mark(?:\s*=\s*(row|column))?)\s*\}/gi,
    (raw, code, _literal, icon, shade, from) => {
      if (code || (icon && !tableIconKey.test(icon))) return raw;
      tokens.push({ from, to: from + raw.length, raw, icon: icon ?? null,
        shade: icon ? null : shade?.toLowerCase() ?? "cell", legacy: false });
      return " ".repeat(raw.length);
    });
  if (resolveLegacyIcon && /[}\w:-]\s*$/.test(masked)) {
    const token = listItemIconTokenSpanAt(masked, key => tableIconKey.test(key) ? resolveLegacyIcon(key) : null);
    if (token?.icon && source[token.tokenFrom - 1] !== "\\" && !segmentInlineSource(source).some(segment =>
      segment.kind !== "text" && segment.from <= token.tokenFrom && segment.to >= token.tokenTo)) {
      tokens.push({ from: token.tokenFrom, to: token.tokenTo, raw: source.slice(token.tokenFrom, token.tokenTo),
        icon: token.key, shade: null, legacy: true });
      tokens.sort((a, b) => a.from - b.from);
    }
  }
  let text = source;
  for (const token of [...tokens].reverse()) {
    text = text.slice(0, token.from) + text.slice(token.to);
  }
  return { text: text.trim(), tokens };
}
