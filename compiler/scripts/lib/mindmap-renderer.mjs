// Build the Markdown Markmap receives. The slide and inline editor share the root convention
// and normalisation before either asks Markmap to lay out the diagram.
export function mindmapOutline(nodes, rootLabel) {
  const all = (nodes || []).filter((n) => n && (n.text || (n.children || []).length));
  if (!all.length) return null;
  const siblingBranches = all.length > 1 && all.some((node) => node.children?.length);
  const root = siblingBranches ? { text: rootLabel || "Mind map" } : all[0];
  const rootedBranches = (root.children || []).filter((node) => node && (node.text || node.children?.length));
  const branches = siblingBranches ? all : rootedBranches.length ? rootedBranches : all.slice(1);
  // Build markmap markdown from the node model: root = `#`, each branch = `##`, everything beneath
  // a branch = nested `-` bullets (markmap nests deeper lists cleanly, so we recurse rather than
  // flatten). Node text stays raw markdown (markmap renders inline **bold**/`code`); we only
  // collapse internal whitespace so each node is one line and the outline parses predictably.
  const clean = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim();
  const lines = [];
  lines.push(`# ${clean(root.text)}`);
  const emitLeaves = (nodes, depth) => {
    nodes.forEach((n) => {
      if (!n || !n.text) return;
      lines.push(`${"  ".repeat(depth)}- ${clean(n.text)}`);
      const kids = (n.children || []).filter((c) => c && (c.text || (c.children || []).length));
      if (kids.length) emitLeaves(kids, depth + 1);
    });
  };
  branches.forEach((br) => {
    lines.push(`## ${clean(br.text)}`);
    emitLeaves((br.children || []).filter((c) => c && (c.text || (c.children || []).length)), 0);
  });
  const outline = lines.join("\n");
  return { outline, branchCount: branches.length, label: clean(root.text) };
}

// Also inlined into the portable slide runtime. Keep the options self-contained.
export function mindmapRenderOptions(accent = "") {
  const colours = ["#0f4bd8", "#0a7a5c", "#c2410c"];
  const start = Math.max(0, colours.indexOf(accent.trim().toLowerCase()));
  return {
    colorFreezeLevel: 2,
    maxWidth: 340,
    color: colours.map((_, i) => colours[(start + i) % colours.length]),
    fitRatio: 0.92,
  };
}

// Markmap has its own Markdown renderer because it lays out nodes at runtime. Set the same
// browser link behaviour there while leaving syntax validation and escaping to Markdown-it.
export function mindmapWithLinks(Transformer, outline, writtenAddress) {
  const transformer = new Transformer();
  const { md } = transformer;
  const renderLink = md.renderer.rules.link_open;
  md.options.linkify = true;
  // The core rule skips code and existing anchors and runs after Markdown emphasis.
  md.inline.ruler.disable("linkify");
  md.linkify.pretest = md.linkify.test = (text) => /[.:]/.test(text);
  md.linkify.match = (text) => {
    const links = [];
    for (let index = 0; index < text.length;) {
      const address = bareUrlAt(text, index);
      if (!address) { index += 1; continue; }
      links.push({ index, lastIndex: address.to, url: address.url, text: address.source, schema: address.url.split(":")[0] + ":" });
      index = address.to;
    }
    return links;
  };
  md.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const href = token.attrGet("href");
    const label = tokens[index + 1];
    if (href) {
      token.attrSet("target", "_blank");
      token.attrSet("rel", "noopener noreferrer");
      if (label?.type === "text" && tokens[index + 2]?.type === "link_close") label.content = writtenAddress(label.content);
    }
    return renderLink ? renderLink(tokens, index, options, env, renderer) : renderer.renderToken(tokens, index, options);
  };
  return transformer.transform(outline).root;
}
import { bareUrlAt } from "./00-inline-protection.mjs";


export function mindmapLinkRuntimeSource() {
  return bareUrlAt.toString() + "\n" + mindmapWithLinks.toString();
}
