---
name: talkweaver
description: Use TalkWeaver, a presentation app. Create and revise talks as Markdown outlines, cut Pathways, convert PowerPoint decks, make handouts (including any handout or follow-up notes after a delivered talk or workshop), process recordings into Scripts or Notes, publish authorised Talk handouts and read or change the app's settings through its command line. Content and app use, not TalkWeaver development.
metadata:
  app: talkweaver
  app-version: 0.44.0
---

# TalkWeaver

Markdown outline = canonical source. Slides and exported decks are projections. A Pathway = an alternate ordered cut of the same slides. A Run = a record of one delivery.

## Reach the app

- Command: `talkweaver <command>`. Installed with this skill by the app (a small script in `~/.local/bin`; add that folder to `PATH` if the command is not found).
- Fallback: the app's own binary with the same arguments: `/Applications/TalkWeaver.app/Contents/MacOS/TalkWeaver <command>`.
- See [CLI](references/cli.md) for `talk status` (open editors), `talk metadata` (title and subtitle), `publish` (Talk handouts), `setup` (Cloudflare, live service, recording storage, transcription), `settings` (preferences and shortcuts) and `agent` (this skill's install state).
- Publish only when the owner asks.
- Use `talkweaver publish <talk path or id>` for that Talk and its configured site. Use `--dry-run` to build and check before sending and `--status` to read previous attempts and diagnostics.
- Check before acting: `talkweaver setup status --json`, `talkweaver settings list --json`. Do only what the states call for.
- On Mac and Unix, `publish` and `publish --dry-run` use TalkWeaver when it is open. Both use the saved outline and warn about unsaved edits. On Windows, close TalkWeaver for either command. `setup` also requires TalkWeaver to be closed.
- Never ask for a token or key in chat; never put one in an argument. See [set-up procedure](references/talkweaver-setup.md).
- Use the app for deck previews and local handout exports. See [available surfaces](references/available-surfaces.md).

## Reuse existing material

Search the material the author has made available before drafting new slides. Keep a source link or file reference with anything you reuse. Check quotations against their source. See the [research folder](references/research-folder.md) for filing material alongside a Talk.

## Establish the task

Locate the vault, the Talk and its `*-outline.md`. Read frontmatter, existing slide IDs, object conventions and the manifest before changing anything. Classify the request: source revision, Pathway, extraction/conversion, handout, recording transcription, Script cleanup, rewritten Notes, app set-up, settings.

For app recording work, identify the exact Talk and Run/session before reading its files. Standalone audio transcription needs only the supplied source and output scope; do not require a nonexistent Talk or Run.

Use only what exists: the commands above, the app's UI when authorised, ordinary file tools. Do not invent a CLI, install a bridge, start a development server or change app code.

## Planning a talk is not this skill's job

This skill covers how TalkWeaver content is structured and operated: outlines, sections and subsections, slide identity, layouts, Pathways, Runs, handouts and recordings. How a talk is planned, sized and reviewed belongs to the author. If the author has a presenting-style skill or notes (pace, slide density, narrative and planning habits), load them before planning and give them to every reviewer. Without one, ask the author for the duration, the audience and an earlier talk of theirs to take the pace from; do not apply a general slides-per-minute rule.

What this skill does require of any plan:

- Implement the planned hierarchy as real section and subsection headings using the content-format contract; a slide count is not structure.
- When the author asks for an outline or proposal first, deliver it before changing the canonical outline, and keep the existing talk intact while it is under review.
- Once implementation is authorised, keep the latest complete version in the main canonical outline and normal Talk entry; preserve an earlier draft as an archive when needed.
- When the author requires every source slide, verify ordered coverage of wording, heading levels, parents and layouts before accepting additions.

## Choose the content operation

- For SVG figures, interactive HTML widgets and source-linked visual galleries with portable insertion codes, use the supported visual formats and keep any insertion instructions with the asset.
- Website or web app on a slide: `[embed: <url>]` first, then one or more screenshots under it as saved views, so the presenter can show the live site and fall back to the screenshots on a slow connection. Capture fresh screenshots into the Talk's `assets/` when none exist:

  ```
  [embed: https://example.org]
  <!-- saved views {capture} -->
  ![Saved view, <date>](assets/<file>.png){capture}
  ```
- Shorter or reordered cut of existing slides: a Pathway. Keep the outline and slide IDs unchanged.
- Revised ideas or wording: precise source edits. Move whole slide blocks with notes, triggers and assets. Do not renumber IDs after a move or title change.
- Before building a custom HTML widget or diagram image, choose a native layout or object from the [layout and object chooser](references/layout-and-object-chooser.md): every registered trigger by content shape, with syntax and an example. Native slides stay editable by the author; a widget is for interaction a slide cannot show.
- Sketch or Scratchpad request: follow [Sketches and the Slide Scratchpad](references/sketches-and-scratchpad.md). Work in the named Scratchpad file and leave the talk outline intact.
- Put the subtitle in the `subtitle:` front-matter field (CLI: `--subtitle`), never as “Title: subtitle”.
- The app adds the final slide automatically. Never author a “Thank you” slide, a `{closing}` slide or any other ending slide. Never set `auto_thanks_slide: false`. Change the automatic closing’s heading with frontmatter `thanks:` and its supporting line with `cta:`.
- New content: a draft outline. Use registered layout and object syntax; do not invent triggers from their English names.
- AI chat or terminal slide (a chat or shell transcript drawn as a slide): `{chat}`, `{chat-lanes}`, `{terminal}`, `{terminal-agent}` per [AI chat and terminal slides](references/talkweaver-ai-chat-and-terminal-slides.md). Strip secrets and personal data first.
- Cross out an icon with `{icon=lucide:phone!}`. Keep `!` inside the braces, immediately after the icon name.
- Formats: [outline and Pathway formats](references/content-formats.md). Research material: [research folder](references/research-folder.md).

## Conversion, handouts and recordings

- For a handout that expands on a recorded talk, draft the Run’s **Notes** from the recording in the Run pack, have them approved in TalkWeaver and export them with the Run handout. It never means a new web page or a page on another site. Use the existing Talk or Run for this deliverable.
- [Extraction and conversion](references/talkweaver-extraction-conversion.md): PowerPoint to outline, import-cleanup packs, gaps report.
- [Handout creation](references/talkweaver-handout-creation.md): select Talk or Run, build the audience export through the app, verify, publish only to an authorised destination.
- [Recording and transcript processing](references/talkweaver-recording-processing.md): locate audio and transcript, clean the Script, draft Notes in the app-prepared pack.

Use the current app contracts for these workflows. Do not create a new website or repair application code to complete an ordinary content request.

## File-only workflow

Before editing a Markdown outline, run `talkweaver talk status "<outline>"`. From the vault, check its Git history for edits in the last two hours (`git log -1 --since="2 hours ago" --follow -- "<outline>"`). The status command checks this computer. Use the Git history to check for recent edits on any computer.

If the talk is open, the history shows a recent edit, or you cannot verify its status, put the changes in `<talk>/scratchpad/agent-proposal-<time>.md` and keep the outline untouched. Mark every proposed slide with `### `, use registered layout syntax, omit slide IDs, and name each insertion point. Follow the [proposal format](references/sketches-and-scratchpad.md#proposed-slides). Tell the author to open **Scratchpad → Proposed**. Otherwise apply authorised edits to a fresh read and preserve unrelated keys and bytes.

Do not edit the slide ledger or manufacture app-save receipts. External edits cannot be described as app-saved, ledgered or undoable without evidence from the app.

## Verify

Check stable IDs, Pathway order, missing references, balanced fences and relative assets. Use a compiler or preview only through an existing verified surface; opening Markdown or running an app build is not a presentation preview. Distinguish source prepared, compiled, visually checked, exported, published. Publishing needs authorisation for that destination; a request for a local preview does not give it.

## Image crop and markup

The app provides the in-process operations `imageEdit.read` and `imageEdit.save`. Read with the target talk's authorised vault root and pooled image id. Save with original id, a version-1 recipe (crop rectangle and arrow/box/highlight/text marks in original oriented pixels), and a live vault-write check. Direct posture; save returns a new image id. Files are a derived PNG plus `<id>.edit.json` in `_assets`, beside the untouched original. Use the returned reference only where requested. Reopening an edited id reads its original and recipe. No external CLI route is provided for these in-process verbs.
For static offline HTML copies of web pages and local widgets, see [Offline web pages](references/offline-web-pages.md).
