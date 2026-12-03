# Sketches and the Slide Scratchpad

## Sketch files

A sketch is a plain UTF-8 Markdown file in `<talk folder>/scratchpad/`, for example `scratchpad/sketch-community-garden.md`. A talk can hold several. Never name a sketch `*-outline.md`. TalkWeaver reserves that filename suffix for talk outlines. Locate the exact sketch named in a Copy for agent request. Edit that file only. A sketch request never edits the talk file.

The author can use plain section lines, bullets and indented details, or paragraphs of prose. To propose specific cuts, put `## ` in front of a section line and `### ` in front of a line that begins a slide. Keep every line and word in its section unless the author asks for rewriting. For example:

```markdown
## Next season
### Repair the beds
- Ask for volunteers
  - Bring gloves and tools
### Share the tools
- Keep a sign-out sheet
```

A sketch with every slide marked this way and only heading or metadata lines outside the slides appears in **Scratchpad → Proposed**. For a prose sketch, open it and choose **Break into slides** to review the cuts. **As marked** follows headings in a mixed sketch. The author decides where any unplaced lines go and clicks **Add to the talk**. This adds the agreed slides with fresh IDs in one undoable edit. The sketch stays in the Scratchpad. Save the sketch once and tell the author what changed.

## Proposed slides

Save a file-only proposal as `scratchpad/agent-proposal-<time>.md` inside the talk folder. Put `### ` before every proposed slide title. Use [registered layout syntax](layout-and-object-chooser.md) and the talk’s usual asset references. Omit `{id=…}` tags. TalkWeaver discards IDs from the proposal’s slide headings and trigger blocks and gives copies fresh IDs.

Use a line `<!-- after: slide-id-or-title -->` immediately under a slide title. It applies to that slide. Put it under a `## ` group heading to set the group’s default. Put it under the proposal’s `# ` title to set the file’s default. Use a stable slide ID or the exact, unique title. With no `after:` comment, a matching `## ` heading means the end of that section in the talk. If the named slide or section cannot be found, the app uses the current insertion place. The author can override the proposal’s placement with **Change place**. Put notes to the author before the first `### ` or inside an HTML comment (`<!-- … -->`). Plain text after a slide heading is part of that slide, including its final paragraphs. Use real `#### ` child headings for layouts that take them. For example:

```markdown
# Garden plans

## Next season
<!-- after: budget-overview -->

### Repair the beds
{iconlist}

- Ask for volunteers
- Bring gloves and tools

### Share the tools
<!-- after: Storage options -->

- Keep a sign-out sheet
```

Tell the author to open **Scratchpad → Proposed**. They can add one slide, tick several, or add all slides from the proposal in one undoable edit. Re-save the same proposal file to update its cards. Leave the talk outline untouched when it is open or its status is uncertain.

## Scratchpad items

Use the exact item and scope in the Copy for agent request. Keep the talk outline and app-owned `scratchpad-state.json` intact.

- **Sketch.** Edit the named Markdown file using the rules above.
- **Agent visual.** Edit the named SVG, HTML or image in `scratchpad/` only when asked. Keep its filename and format. Optional sidecar `<filename>.json` supplies `title`, `description` and `sources` (each with a `label` and `url`).
- **Proposed slide or picked slide.** Use the selected Markdown in the request to make a new proposal in `scratchpad/`. Keep the snapshot and its source talk intact.

The author uses the Scratchpad to compare items and decide what to insert. **Keep** and **Reject** mark an item. **Insert** copies it into the talk and leaves the original item in the Scratchpad.
