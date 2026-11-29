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
