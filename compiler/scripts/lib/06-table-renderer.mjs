// Shared by slide compilation and the editor's table card.
import { escapeHtml } from "./00-html.mjs";
import { renderInline } from "./00-inline-render.mjs";
import { protectInlineSegments } from "./00-inline-protection.mjs";
import { iconBaseKey, iconIsCrossed } from "./icon-cross.mjs";
import { tableCellParts, tableHasTopHeader, tableStyle } from "./table-markup.mjs";

export function renderTableBlock(block, drawIcon = () => "", resolveLegacyIcon) {
  const style = block.style ?? tableStyle();
  const top = tableHasTopHeader(style);
  const first = style.headers === "both" || style.headers === "column";
  const cells = [block.header, ...block.rows];
  const width = Math.max(block.alignments?.length ?? 0, ...cells.map(row => row.length));
  const pictures = new Map();
  const picture = (key) => {
    if (!pictures.has(key)) pictures.set(key, drawIcon(key));
    return pictures.get(key);
  };
  const rows = cells.map(row => Array.from({ length: width }, (_, i) => {
    const parts = tableCellParts(row[i] ?? "", block.legacyList ? resolveLegacyIcon : undefined);
    const symbol = parts.text === "✓" ? "check" : parts.text === "✗" ? "x" : null;
    return {
      text: symbol ? "" : parts.text,
      icons: [...parts.tokens.flatMap(token => token.icon ? [token.icon] : []), ...(symbol ? [symbol] : [])],
      shades: parts.tokens.map(token => token.shade),
    };
  }));
  const numeric = tableNumericColumns(rows.slice(1).map(row => row.map(cell => cell.text)), width);
  const shadedColumns = new Set();
  rows.forEach(row => row.forEach((cell, column) => {
    if (cell.shades.includes("column")) shadedColumns.add(column);
  }));
  const classes = ["slide-table"];
  if (!top) classes.push("table-noheader");
  if (!style.columnRules) classes.push("table-nocolumns");
  if (style.rowBands) classes.push("table-row-bands");
  const density = rows.length >= 10 ? ' data-list-density="dense"' : rows.length >= 7 ? ' data-list-density="long"' : "";
  const renderRow = (row, head = false) => {
    const shaded = row.some(cell => cell.shades.includes("row"));
    return `<tr>${row.map((cell, column) => {
      const scope = head ? "col" : first && column === 0 ? "row" : "";
      const tag = scope ? "th" : "td";
      const numberColumn = numeric[column];
      const alignment = block.alignments ? block.alignments[column] ?? "left" : numberColumn ? "right" : "left";
      const cellClasses = [`table-align-${alignment}`];
      if (numberColumn) cellClasses.push("num");
      if (shaded || cell.shades.includes("cell") || shadedColumns.has(column)) cellClasses.push("table-shaded");
      const icons = cell.icons.map(key => {
        const base = iconBaseKey(key).replace(/^lucide:/, "");
        const status = base === "check" ? " check" : base === "x" ? " cross" : "";
        const label = status ? ` role="img" aria-label="${base === "check" ? "Tick" : "Cross"}${iconIsCrossed(key) ? ", crossed out" : ""}"` : ' aria-hidden="true"';
        return `<span class="table-icon${status}" data-table-icon="${escapeHtml(key)}"${label}>${picture(key)}</span>`;
      }).join("");
      const { masked, restore } = protectInlineSegments(cell.text, segment => segment.kind === "code"
        ? `<code>${escapeHtml(segment.content)}</code>` : renderInline(segment.source));
      const text = restore(renderInline(masked)).replaceAll("\n", "<br>");
      const empty = !text && !icons && !style.blankEmpty ? '<span class="table-empty" aria-hidden="true">–</span>' : "";
      const spacing = icons && text ? " " : "";
      return `<${tag} class="${cellClasses.join(" ")}"${scope ? ` scope="${scope}"` : ""}>${icons}${spacing}${text}${empty}</${tag}>`;
    }).join("")}</tr>`;
  };
  const head = top ? `<thead>${renderRow(rows[0], true)}</thead>` : "";
  const body = rows.slice(top ? 1 : 0).map(row => renderRow(row)).join("");
  return `<table class="${classes.join(" ")}"${density}>${head}<tbody>${body}</tbody></table>`;
}

export function tableFromColumns(header, columns) {
  const height = Math.max(0, ...columns.map(column => column.length));
  const rows = Array.from({ length: height }, (_, row) => columns.map(column => column[row] ?? ""));
  const numericCols = tableNumericColumns(rows.map(row => row.map(cell => tableCellParts(cell).text)), columns.length);
  return { type: "table", header, rows, numericCols, legacyList: true };
}

export function tableNumericColumns(rows, width) {
  return Array.from({ length: width }, (_, column) => {
    const values = rows.map(row => row[column]).filter(Boolean);
    return values.length > 0 && values.every(text => /\d/.test(text) && !/[a-z]{3,}/i.test(text));
  });
}
