// Slide propagation engine (ADR-0032): where-used status, human-readable line
// diff, and the loss-proof adoptVersion. Plain Node — no Electron — so
// scripts/test-propagation.mjs exercises it directly; Task 3's IPC layer is a
// thin wrapper. Depends on 13-slide-ledger only (never 12-outline-edit: block
// location comes from extractIdSlides, which already handles ids on the
// heading or Trigger line).
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { scanFencedLines } from "./03-object-token.mjs";
import {
  extractIdSlides, normalizeDepth, listVersions,
  recordOutlineSave, sealSlideHead, whereUsed,
} from "./13-slide-ledger.mjs";
import { resolveSlideId } from "./slide-id.mjs";

const HEADING_RE = /^(#{1,6})\s/;

// Comparison canon — MUST be exactly the rule recordOutlineSave stores with,
// or status judgements would disagree with the ledger byte-for-byte.
const canon = (md) => normalizeDepth(md).replace(/\n+$/, "");

// Local copy of 13's writeFileAtomic (not exported there): temp + rename so a
// crash mid-write can never leave a truncated outline behind.
function writeFileAtomic(path, data) {
  const tmp = path + ".tmp";
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, path);
  } catch (err) {
    // Best-effort: never strand a .tmp next to the outline on failure.
    try { unlinkSync(tmp); } catch { /* tmp may not exist; original error wins */ }
    throw err;
  }
}

// Where an outline's text comes from and goes to (one writer for talk files, 2026-09-27). The default
// is the file itself (tests, headless callers). The app passes its one writer
// (src/main/talk-writer.ts): an open talk is read from and written through its editor buffer, and a
// closed one is written in place under the file's lock.
//   read(abs)                          → Promise<string>
//   write(abs, transform, { beforeEditorApply? })
//        → Promise<{ ok: true, changed, text } | { ok: false, error }>
//     transform(current) returns the new text (its input → nothing written), optionally async;
//     beforeEditorApply(next) runs just before an editor buffer applies it (editor route only).
export const fileOutlineIO = {
  async read(abs) { return readFileSync(abs, "utf8"); },
  async write(abs, transform) {
    try {
      const current = readFileSync(abs, "utf8");
      const result = transform(current);
      const next = typeof result === "string" ? result : await result;
      if (next !== current) writeFileAtomic(abs, next);
      return { ok: true, changed: next !== current, text: next };
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }
  },
};

// Shift a block so its root heading sits at `targetDepth` — same delta logic
// as 13's normalizeDepth (which is fixed at depth 3); fenced lines are opaque.
function redepthTo(markdown, targetDepth) {
  const lines = String(markdown).split("\n");
  const fenced = scanFencedLines(lines).flags;
  const root = fenced[0] ? null : lines[0]?.match(HEADING_RE);
  if (!root) return markdown;
  const delta = targetDepth - root[1].length;
  if (delta === 0) return markdown;
  return lines
    .map((l, i) => {
      const h = fenced[i] ? null : l.match(HEADING_RE);
      if (!h) return l;
      const depth = Math.min(6, Math.max(1, h[1].length + delta));
      return "#".repeat(depth) + l.slice(h[1].length);
    })
    .join("\n");
}

// Locate the id's block as line range [start, bodyEnd) — bodyEnd excludes the
// trailing blank lines that separate it from the next block, so a splice
// leaves every byte outside the block (including that separation) untouched.
function locateBlock(lines, id) {
  // Canonical path: extractIdSlides (### blocks, comment/fence-safe).
  const text = lines.join("\n");
  const hit = extractIdSlides(text).find((s) => s.id === id);
  if (hit) {
    const heading = lines[hit.headingLine]?.match(HEADING_RE);
    return {
      start: hit.headingLine,
      bodyEnd: hit.headingLine + hit.markdown.split("\n").length,
      depth: heading ? heading[1].length : 3,
    };
  }
  // Fallback: a block whose root heading sits deeper than ### (re-indented
  // placement, ADR-0033 readiness) is invisible to extractIdSlides; scan for
  // any deeper heading carrying the id on itself or its Trigger line.
  const fenced = scanFencedLines(lines).flags;
  for (let i = 0; i < lines.length; i += 1) {
    const m = fenced[i] ? null : lines[i].match(HEADING_RE);
    if (!m || m[1].length < 3) continue;
    const depth = m[1].length;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j += 1) {
      const h = fenced[j] ? null : lines[j].match(HEADING_RE);
      if (h && h[1].length <= depth) { end = j; break; }
    }
    // The shared slide-id resolver (slide-id.mjs), bounded to [i, end): the heading's own id, else
    // the last id of its (possibly blank-separated) prelude. A heading line is never `{…}`-only, so
    // an adjacent stamped heading can never be misread as this block's Trigger line — the rule
    // subsumes the old nextIsHeading guard.
    if (resolveSlideId(lines, i, end)?.id === id) {
      let bodyEnd = end;
      while (bodyEnd > i + 1 && lines[bodyEnd - 1] === "") bodyEnd -= 1;
      return { start: i, bodyEnd, depth };
    }
  }
  return null;
}

// Pure text op: replace the {id=…} block for `id` inside outline text with
// versionMarkdown, re-depthed to the block's existing root depth. Byte-precise
// outside the block. Returns new text, or null when the id is not in the text.
export function replaceSlideBlock(text, id, versionMarkdown) {
  const lines = String(text).split("\n");
  const loc = locateBlock(lines, id);
  if (!loc) return null;
  const replacement = redepthTo(String(versionMarkdown), loc.depth)
    .replace(/\n+$/, "")
    .split("\n");
  return [...lines.slice(0, loc.start), ...replacement, ...lines.slice(loc.bodyEnd)].join("\n");
}

// One where-used row per outline carrying the id, judged against the ledger
// (ADR-0032): 'identical' to the version being adopted, 'behind' (matches an
// older recorded version), or 'diverged' (matches no recorded version).
export function slideStatus(vaultRoot, id, adoptMarkdown) {
  const adopt = canon(adoptMarkdown);
  const history = listVersions(vaultRoot, id).map((v) => v.markdown);
  const rows = [];
  for (const { talk, outline } of whereUsed(vaultRoot, id)) {
    const slide = extractIdSlides(readFileSync(join(vaultRoot, outline), "utf8"))
      .find((s) => s.id === id);
    if (!slide) continue; // outline changed between scan and read: skip
    const current = canon(slide.markdown);
    const status = current === adopt ? "identical"
      : history.includes(current) ? "behind"
      : "diverged";
    rows.push({ talk, outline, status, currentMarkdown: slide.markdown, headingLine: slide.headingLine });
  }
  return rows;
}

// Side-by-side line diff via classic LCS: [{ kind: 'same'|'del'|'add', text }].
// Slides are tiny, so O(n·m) table + backtrack is plenty (ADR-0032: human-read
// diff, no three-way merge).
export function lineDiff(a, b) {
  const A = String(a).split("\n");
  const B = String(b).split("\n");
  const n = A.length;
  const m = B.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lcs[i][j] = A[i] === B[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ kind: "same", text: A[i] }); i += 1; j += 1; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) { out.push({ kind: "del", text: A[i] }); i += 1; }
    else { out.push({ kind: "add", text: B[j] }); j += 1; }
  }
  while (i < n) { out.push({ kind: "del", text: A[i] }); i += 1; }
  while (j < m) { out.push({ kind: "add", text: B[j] }); j += 1; }
  return out;
}

// The loss-proof adoption (ADR-0032). Per target, in this exact order:
//   1. pre-record the target's CURRENT content — versions any unsaved drift
//   2. sealSlideHead — closes the coalesce window, so a post-adoption record
//      can never coalesce over (and destroy) the content just replaced
//   3. replace the block, write the outline (through `io`, see fileOutlineIO)
//   4. post-record — the adopted state becomes the (fresh, unsealed) head
// Steps 1–3 run on the talk's CURRENT text as `io` has it (the open editor buffer in the app).
// Per-target isolation: one failing target must not abort the rest.
// `targetOutlines` are vault-relative paths, as returned by whereUsed/slideStatus.
export function prepareSlideAdoption(vaultRoot, outlinePath, current, id, versionMarkdown, now) {
  const outline = relative(vaultRoot, outlinePath).split(sep).join("/");
  const pre = recordOutlineSave(vaultRoot, outlinePath, current, { now });
  if (pre.collisions.includes(id)) {
    throw new Error(`duplicate {id=${id}} in ${outline}: current content cannot be versioned, not adopting`);
  }
  const next = replaceSlideBlock(current, id, versionMarkdown);
  if (next === null) throw new Error(`{id=${id}} not found in ${outline}`);
  sealSlideHead(vaultRoot, id, "replaced-by-adoption");
  return next;
}

export async function adoptVersion(vaultRoot, id, versionMarkdown, targetOutlines, {
  now = Date.now(), io = fileOutlineIO, prepare = prepareSlideAdoption, record = recordOutlineSave,
} = {}) {
  const replaced = [];
  const failed = [];
  for (const outline of targetOutlines) {
    const talk = basename(outline).replace(/-outline\.md$/, "");
    try {
      const abs = join(vaultRoot, outline);
      const written = await io.write(abs, (current) => prepare(vaultRoot, abs, current, id, versionMarkdown, now));
      if (!written.ok) throw new Error(written.error);
      await record(vaultRoot, abs, written.text, { now });
      replaced.push({ talk, outline });
    } catch (err) {
      failed.push({ talk, outline, error: String(err?.message ?? err) });
    }
  }
  return { replaced, failed };
}
