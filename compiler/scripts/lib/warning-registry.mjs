export const WARNING_SEVERITIES = ['error', 'warning', 'hint']
export const WARNING_SURFACES = ['strip-badge', 'inspector', 'doctor', 'never-ui']

const warning = (id, severity, message, remedy, surfaces = ['doctor']) => ({
  id, severity, message, remedy, surfaces
})

// Compiler warning definitions are data so every UI surface uses the same language and remedy.
// `{payload}` is the complete suffix after the first colon; `{1}`, `{2}`… address its segments.
export const WARNING_REGISTRY = [
  warning('live-page-captures-unreadable', 'warning', 'Some saved views for slide {1} could not be read from {2}.', 'Open the page and capture the missing views again.', ['strip-badge', 'inspector', 'doctor']),
  warning('capture-not-a-saved-view', 'warning', 'Slide {1} names a picture that is not a saved view: {2}.', 'Capture the page in TalkWeaver and choose one of its saved views.', ['strip-badge', 'inspector', 'doctor']),
  warning('asset-outside-vault', 'error', 'Slide {1} names {2}. This file is outside the talk’s vault, so it was not included.', 'Move the file into the talk’s folder or its vault and point the reference at it there.', ['strip-badge', 'inspector', 'doctor']),
  warning('audio-asset-only', 'hint', 'Slide {1} audio stays as an external asset: {2}.', 'Keep the audio file beside the exported talk; handouts and phones show the chip as a label.', ['doctor']),
  warning('accent-unknown', 'warning', 'Unknown accent colour: {payload}.', 'Choose a named accent from Deck design.'),
  warning('beats-records-mismatch', 'error', 'Presentation sequence and slide records disagree at {payload}.', 'Rebuild the deck and inspect the affected slide structure.'),
  warning('board-columns-few', 'warning', 'Board slide {1} has {2} column(s); a board needs at least two.', 'Add columns as list items under the board’s heading, two to four.', ['strip-badge', 'inspector', 'doctor']),
  warning('board-columns-many', 'warning', 'Board slide {1} has {2} columns; a board shows only the first four.', 'Keep at most four columns, one list item each.', ['strip-badge', 'inspector', 'doctor']),
  warning('board-column-name-long', 'warning', 'A column name on board slide {1} is longer than 16 characters: {2}.', 'Shorten the column name: it is a tab on the phone.', ['strip-badge', 'inspector', 'doctor']),
  warning('board-column-hint-long', 'warning', 'The hint for column {2} on board slide {1} is longer than 60 characters.', 'Shorten the hint to one line of 60 characters or fewer.', ['strip-badge', 'inspector', 'doctor']),
  warning('board-instructions-long', 'warning', 'The instructions on board slide {1} are {2} characters; the most is 160.', 'Shorten the paragraph under the board’s heading.', ['strip-badge', 'inspector', 'doctor']),
  warning('board-example-long', 'warning', 'The example card on board slide {1} is {2} characters; the most is 140.', 'Shorten the “>” example line.', ['strip-badge', 'inspector', 'doctor']),
  warning('board-live-limit', 'error', 'Board slide {1}: the {2} is {3} characters; a live session refuses the whole board above {4}.', 'Shorten it below the limit before going live (the Inspector’s counters show the recommended lengths).', ['strip-badge', 'inspector', 'doctor']),
  warning('board-setting-invalid', 'warning', 'Board slide {1} has a setting that could not be read: {2}; the default applies.', 'Choose the setting in the Inspector’s Board section.', ['strip-badge', 'inspector', 'doctor']),
  warning('bg-unknown', 'warning', 'Unknown background treatment: {payload}.', 'Choose a registered background treatment.'),
  warning('blocks-unparsed', 'warning', 'The block grid value could not be read: {payload}.', 'Use a rows-by-columns value such as 2x3.'),
  warning('cards-iconlist-alias', 'hint', 'Slide {payload} writes {iconlist} on a cards slide; it is read as the cards Icons option.', 'Write {icons} on the cards slide, or leave the alias — both render the same icons.', ['inspector', 'doctor']),
  warning('carousel-empty', 'warning', 'Carousel slide {payload} has no content to step through; its title is shown instead.', 'Put one block per step under the heading, or use #### headings for each step.', ['strip-badge', 'inspector', 'doctor']),
  warning('carousel-on-sections', 'warning', 'Carousel mode cannot sequence section node {payload}.', 'Apply carousel to child slides rather than the section heading.'),
  warning('chart-unparsed', 'warning', 'A chart line could not be parsed: {payload}.', 'Rewrite the line using the documented chart syntax.'),
  warning('colour-unknown', 'warning', 'Unknown deck title colour: {payload}.', 'Choose a title colour offered by Deck settings.'),
  warning('code-too-long', 'warning', 'Code on slide {payload} cannot fit at the 31px type floor.', 'Shorten the code, split it across slides or move detail into notes.', ['strip-badge', 'inspector', 'doctor']),
  warning('title-look-unknown', 'warning', 'Unknown deck title look: {payload}.', 'Choose a title look offered by Deck settings: tab (the index tab, the default), full, kicker, label, tab-strip or intro-then-none. Until then the index tab is used.'),
  warning('title-look-tone-unknown', 'warning', 'Unknown title look tone: {payload}.', 'Choose strong or soft.'),
  warning('claim-style-unknown', 'warning', 'Unknown deck claim treatment: {payload}.', 'Choose a claim treatment offered by Deck settings.'),
  warning('screenshot-list-unknown', 'warning', 'Unknown deck arrangement for screenshots beside a list: {payload}.', 'Choose beside or stacked.'),
  warning('screenshot-style-unknown', 'warning', 'Unknown deck screenshot treatment: {payload}.', 'Choose a screenshot treatment offered by Deck settings.'),
  warning('compare-extra-groups', 'warning', 'Compare slide “{payload}” has more than two groups.', 'Keep two comparison groups or choose a multi-group layout.'),
  warning('conceptmap-unparsed', 'warning', 'A concept-map line could not be parsed: {payload}.', 'Rewrite the line using the documented concept-map syntax.'),
  warning('contrast-groups-count', 'warning', 'Contrast slide {payload} does not have the expected group count.', 'Use two or three groups, or choose a different layout.'),
  warning('contrast-variant-unknown', 'warning', 'Unknown contrast variant: {payload}.', 'Choose a registered contrast variant.'),
  warning('vs-row-no-icon', 'warning', 'Slide {1} has {2} compare or contrast row(s) without an icon; they are drawn without one.', 'Write {icon=name} at the end of the row to choose its icon (on a contrast row, after the left text for the left side and at the end for the right side).', ['inspector', 'doctor']),
  warning('countdown-unparsed', 'warning', 'Countdown duration could not be read: {payload}.', 'Use a duration such as 5m or 30s.'),
  warning('deck-flag-unknown', 'warning', 'Deck setting “{1}” could not be read as on or off: {2}.', 'Write true or false, or clear the setting to take the default.'),
  warning('divider-default-suppressed-by-tokens', 'hint', 'Slide {1} kept its own triggers ({2}) instead of becoming a section divider.', 'Remove those triggers if this heading should divide the talk.'),
  warning('duplicate-slide-id-merged', 'warning', 'A slide carried several ids: {payload}.', 'The kept id is the one the slide’s history and recordings use; delete the other {id=…} if it is still there.'),
  warning('duplicate-slide-id', 'error', 'Duplicate slide id: {payload}.', 'Give each slide a unique stamped id.'),
  warning('duration-unparsed', 'warning', 'Talk duration could not be read: {payload}.', 'Use a duration in minutes or a supported time format.'),
  warning('font-both-keys', 'warning', 'font and typeface name different faces; font wins.', 'Keep only font.'),
  warning('font-unknown', 'warning', 'Unknown deck font: {payload}.', 'Choose a font offered by Deck design.'),
  warning('frontmatter-trigger-ignored', 'hint', 'Slide-only trigger was ignored in frontmatter: {payload}.', 'Move this trigger to the relevant slide.'),
  warning('heading-level-gap', 'warning', 'Heading hierarchy jumps at line {payload}.', 'Adjust the heading level so it descends one level at a time.'),
  warning('icon-gap', 'hint', 'No curated icon matches “{payload}”.', 'Choose an icon explicitly or reword the concept.', ['never-ui']),
  warning('icon-semantic-needed', 'hint', 'Slide {1} needs an icon decision for “{2}”.', 'Choose an explicit icon for the item or leave the list plain.', ['never-ui']),
  warning('icon-suggested', 'hint', 'Slide {payload} could use an icon treatment.', 'Add {iconlist} only if icons improve the slide.', ['never-ui']),
  warning('iconlist-no-icons', 'warning', 'No icons resolved for this icon list on slide {payload}; it rendered without icons.', 'Choose concrete icon names for the items or remove the icon-list treatment.', ['strip-badge', 'inspector', 'doctor']),
  warning('iconlist-unknown', 'warning', 'Unknown icon-list variant: {payload}.', 'Choose a registered icon-list variant.'),
  warning('image-grid-stray-labels', 'warning', 'Image grid “{1}” has {2} unmatched label content.', 'Pair each label with an image or remove the stray text.'),
  warning('invalid-slide-role', 'warning', 'Slide {1} has unknown role “{2}”.', 'Choose a registered slide role.'),
  warning('legacy-outline', 'hint', 'This talk uses the legacy outline format.', 'Migrate the outline to the current format before structural editing.'),
  warning('linking-slide-missing-target', 'warning', 'Linking slide {payload} has no target.', 'Set the slide it prepares for.'),
  warning('links-index-empty', 'hint', 'The links index is switched on but this deck has no links to list.', 'Add a link to a slide, or switch the links index off.'),
  warning('logo-colour-unknown', 'warning', 'Unknown deck logo colour: {payload}.', 'Choose unified or brand for the logo colour.'),
  warning('media-budget-exhausted', 'hint', 'Slide {1} keeps {2} outside this export: the deck’s media budget is spent.', 'Keep the assets folder beside this copy, or trim the deck’s media.', ['doctor']),
  warning('missing-asset', 'error', 'Slide {1} cannot find asset {2}.', 'Restore the asset or update the source path.'),
  warning('widget-media-omitted', 'warning', 'Slide {1} left out widget file {2} to fit the media budget.', 'Reduce the size of the widget’s files.', ['strip-badge', 'inspector', 'doctor']),
  warning('missing-widget-dependency', 'warning', 'Slide {1} could not include widget resource {2}.', 'Restore the resource beside the widget and check its relative path.'),
  warning('missing-image', 'error', 'Slide {1} cannot find image {2}.', 'Restore the image or update the source path.'),
  warning('publish-image-unavailable', 'warning', 'TalkWeaver could not stage image {2} for slide {1}. The image is unavailable in the handout.', 'Check that the image can be opened from disk, then publish again.', ['never-ui']),
  warning('publish-media-poster', 'warning', 'TalkWeaver could not include video {2} on slide {1} and used its poster or a placeholder.', 'Check that the video can be opened from disk, then publish again.', ['never-ui']),
  warning('missing-source-ref', 'warning', 'Slide {payload} has no source reference.', 'Add a source reference or mark the slide as linking.'),
  warning('numbered-unknown', 'warning', 'Unknown number style: {payload}.', 'Choose a registered number style: mono, plain or styled.'),
  warning('section-colours-unknown', 'warning', 'Unknown section colour in section-colours: {payload}.', 'Use blue, amber, deep-blue, light or light-amber, or off.'),
  warning('section-colour-unknown', 'warning', 'Unknown section colour: {payload}.', 'Use blue, amber, deep-blue, light or light-amber.'),
  warning('palette-unknown', 'warning', 'Unknown deck palette: {payload}.', 'Choose a palette offered by Deck settings.'),
  warning('poll-authoring-invalid', 'warning', 'Invalid poll on slide {1}: {2}', 'Correct the poll type, labels or options before collecting responses.'),
  warning('poll-type-unknown', 'warning', 'Unknown poll type: {payload}.', 'Choose single, multiple, open, ranking, rating, categorisation or board for the poll.'),
  warning('poll-limit-invalid', 'error', 'Poll limit is invalid: {payload}.', 'Set a positive whole number; selections must not exceed the number of options. Free text also accepts unlimited.', ['strip-badge', 'inspector', 'doctor']),
  warning('pollresults-unknown', 'warning', 'Unknown poll result visibility: {payload}.', 'Choose live or held for the poll results.'),
  warning('prework-check-not-single', 'warning', 'Quick check {1} is not a single-choice poll ({2}).', 'Write {poll=single} on the quick check’s trigger line.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-check-right-many', 'warning', 'Quick check {1} marks {2} options as right.', 'Mark exactly one option with {right}; the Inspector’s Right answer does it for you.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-check-right-missing', 'warning', 'Quick check {1} has no right answer.', 'Choose the right answer in the Inspector, or end the right option with {right}.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-minutes-invalid', 'warning', 'Pre-task {1} has a time that could not be read: {2}; 10 minutes applies.', 'Choose the time in the Inspector’s Pre-task section: 5, 10, 20 or 30 minutes.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-readonly-without-task', 'warning', 'Slide {1} sets {{2}}, which applies only to a pre-task.', 'Add {task} to the slide, or remove the token.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-right-misplaced', 'warning', 'Quick check {1} has {2} {right} marker(s) where the Inspector would not write one; they are removed from what participants see.', 'Choose the right answer in the Inspector, which writes {right} at the end of the right option.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-kind-conflict', 'warning', 'Slide {1} is both a pre-task and a {2}; it is read as a pre-task.', 'Keep one: {task}, or the poll with its {check}.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-results-unknown', 'warning', 'Slide {1} shows the answers of “{2}”, which is not a step of the Before the session section.', 'Choose a step in the Inspector’s Results section, or remove {results=…}.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-local-on-slide', 'warning', 'Step {1} is marked {local}, but a slide or video has no answer to keep on the phone; its read mark is still counted.', 'Remove {local}, or put it on a task, quick check or question.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-results-local', 'warning', 'Slide {1} shows the answers of “{2}”, which is Local only: its answers stay on participants’ phones, so the slide has nothing to show.', 'Set the step to Sent to you (remove {local}), or remove {results=…}.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-results-invalid', 'warning', 'Slide {1} names “{2}” in {results=…}, which is not a work file and a step.', 'Write {results=<work file id>/<step id>}, or choose the step in the Inspector’s Results section.', ['strip-badge', 'inspector', 'doctor']),
  warning('results-file-not-attached', 'hint', 'Board slide {1} shows the answers of “{2}”, but that work file is not attached to this Run; the board opens empty.', 'Attach the file to the Run, or point the slide at a file the Run carries.', ['doctor']),
  warning('results-file-not-sent', 'hint', 'Board slide {1} shows the answers of “{2}”, but this Run has not sent that file yet; the board opens empty.', 'Publish the Run’s work first: the slide reads the revision the Run pinned.', ['doctor']),
  warning('results-step-missing', 'warning', 'Board slide {1} shows the answers of “{2}”, but the revision this Run pinned has no such step; the board opens empty.', 'Point the slide at a step of the pinned revision, or plan a new Run that sends the current file.', ['doctor']),
  warning('results-step-local', 'warning', 'Board slide {1} shows the answers of “{2}”, which is Local only in the revision this Run pinned: its answers stay on participants’ phones, so the board opens empty.', 'Set the step to Sent to you in Work files and plan a new Run, or point the slide at another step.', ['doctor']),
  warning('results-no-answers', 'hint', 'Board slide {1} shows the answers of “{2}”, which has no text answers on this Run yet; the board opens empty.', 'Wait for answers, or star some on the Run page once they arrive.', ['doctor']),
  warning('results-over-cap', 'hint', 'Board slide {1} shows the answers of “{2}”: {3} answers are more than a board opens with, so the first {4} are used.', 'Star the answers you want on the Run page; starred answers open first, in your order.', ['doctor']),
  warning('results-vault-unavailable', 'hint', 'Board slide {1} takes answers from a Run of “{2}”, but the vault that Run is in is not open; the board opens empty.', 'Open that vault again before going live, or start the session from the talk in the vault that holds the Run.', ['doctor']),
  warning('results-section-step-on-file-run', 'warning', 'Board slide {1} shows the answers of section step “{2}”, but this Run’s pre-work is a work file; the board opens empty.', 'Write {results=<work file id>/<step id>} to show a work-file step’s answers.', ['doctor']),
  warning('results-work-unknown', 'warning', 'Board slide {1} names the work file “{2}”, which is not in the vault.', 'Choose a file from Work files, or remove {results=…}.', ['doctor']),
  warning('results-work-step-unknown', 'warning', 'Board slide {1} names step “{3}”, which the current “{2}” does not have.', 'Choose a step the file has, or remove {results=…}.', ['doctor']),
  warning('results-work-step-local', 'warning', 'Board slide {1} names step “{3}” of “{2}”, which is Local only: its answers stay on participants’ phones.', 'Set the step to Sent to you in Work files, or point the slide at another step.', ['doctor']),
  warning('prework-section-duplicate', 'warning', 'The talk has a second pre-work section ({1}); only the first is the pre-work form.', 'Keep one {prework} section and move its steps into it.', ['strip-badge', 'inspector', 'doctor']),
  warning('prework-section-retired', 'warning', 'Pre-work now lives in a work file. The {prework} section {1} is left out of presenting until it is moved.', 'Choose Move to a work file in the Layout Doctor: it writes the file, names it as the talk’s pre-work and removes the section.', ['doctor']),
  warning('prework-section-empty', 'hint', 'The pre-work section {1} has no steps.', 'Add the steps as slides under the {prework} section.', ['inspector', 'doctor']),
  warning('prework-token-outside', 'warning', 'Slide {1} uses {{2}}, which only means something on a step of the Before the session section.', 'Move the slide into the {prework} section, or remove the token.', ['strip-badge', 'inspector', 'doctor']),
  warning('reactions-duplicate', 'hint', 'Slide {1} names the same reaction twice; the bar offers it once.', 'Name each reaction once.', ['strip-badge', 'inspector', 'doctor']),
  warning('reactions-label-like-named', 'hint', 'Slide {1} has a custom reaction label spelled like the named reaction {2}; it shows as a label in words, without the icon.', 'Write the name in lower case for the named reaction with its icon, or keep the label.', ['strip-badge', 'inspector', 'doctor']),
  warning('reactions-label-too-long', 'warning', 'A reaction label on slide {1} is longer than 40 characters; it is cut to 40.', 'Shorten the label to 40 characters or fewer.', ['strip-badge', 'inspector', 'doctor']),
  warning('reactions-list-space', 'warning', 'No space after the comma in {reactions=…} on slide {1}: the list stopped at the space, and what follows was read as separate triggers.', 'Write the list without spaces, as {reactions=agree,disagree}; quote a label with spaces, as "Too fast".', ['strip-badge', 'inspector', 'doctor']),
  warning('reactions-off-with-others', 'warning', 'Slide {1} turns reactions off and also names reactions; reactions stay off.', 'Write {reactions=off} on its own, or remove off.', ['strip-badge', 'inspector', 'doctor']),
  warning('reactions-too-many', 'warning', 'Slide {1} names {2} reactions; the bar offers only the first four.', 'Keep at most four reactions on a slide.', ['strip-badge', 'inspector', 'doctor']),
  warning('quote-too-long', 'warning', 'Quote on slide {payload} cannot fit at the 31px type floor.', 'Shorten the quotation or split it across slides.', ['strip-badge', 'inspector', 'doctor']),
  warning('quote-form-too-long', 'warning', 'Quote on slide {1} is too long for the {2} form at the 44 px minimum.', 'Shorten the quotation, or set the quote form to Plain, which splits a long quote across slides.', ['strip-badge', 'inspector', 'doctor']),
  warning('quote-form-several-quotes', 'warning', 'This slide has more than one quote, so it shows as a plain quote.', 'Keep one quote on the slide to use a quote form, or choose Automatic or Plain.', ['strip-badge', 'inspector', 'doctor']),
  warning('quote-form-other-content', 'warning', 'This slide has other content beside the quote, so it shows as a plain quote.', 'Remove the other content to use a quote form, or choose Automatic or Plain.', ['strip-badge', 'inspector', 'doctor']),
  warning('quote-form-no-words', 'warning', 'Quote on slide {1} has no quoted words.', 'Type the words after ">". For a post on X, the Inspector can fetch them from the link.', ['strip-badge', 'inspector', 'doctor']),
  warning('quote-form-picture-unused', 'hint', 'Slide {1} has a picture that this quote form does not draw.', 'Remove the image line, or choose a quote form that shows a picture (Video, Book, Paper or Web).', ['inspector', 'doctor']),
  warning('quote-form-picture-no-alt', 'hint', 'The picture on quote slide {1} has no alt text.', 'Describe the picture in the square brackets of the image line.', ['inspector', 'doctor']),
  warning('quote-form-source-empty', 'hint', 'The source line of quote slide {1} gave the chosen form nothing to show.', 'Write the source line in the shape the form reads, or choose Plain.', ['inspector', 'doctor']),
  warning('quote-form-title-unpainted', 'hint', 'Slide {1} sets {title=show}, which a quote form ignores.', 'Remove {title=show}, or set the quote form to Plain to show the title.', ['inspector', 'doctor']),
  warning('remind-missing-time', 'warning', 'Reminder has no usable time: {payload}.', 'Add remind-at or remind-in to the reminder.'),
  warning('remind-unparsed', 'warning', 'Reminder time could not be read: {payload}.', 'Use a supported clock time or relative duration.'),
  warning('retired-title-compact', 'hint', 'Slide {payload} still sets the retired compact title treatment.', 'Remove the token — the slide already renders in its layout’s own title regime.', ['inspector', 'doctor']),
  warning('play-on-next-autoplay', 'hint', 'Slide {1}: {2} has both {play-on-next} and {autoplay}; it plays on Next.', 'Remove {autoplay} from the file, or remove {play-on-next} to have it start with the slide.', ['inspector', 'doctor']),
  warning('play-on-next-ignored', 'warning', 'Slide {1}: {play-on-next} does nothing on {2}; only a video or audio file can play as a step.', 'Remove {play-on-next}, or use a video or audio file. A YouTube or Vimeo player is started by hand with Play.', ['inspector', 'doctor']),
  warning('remote-audio', 'hint', 'Slide {payload} contains a remote audio file.', 'Check the audio online before presenting.', ['doctor']),
  warning('remote-embed', 'hint', 'Slide {payload} contains a remote embed.', 'Check the site online before presenting.', ['doctor']),
  warning('remote-video', 'hint', 'Slide {payload} contains a remote video.', 'Check the video online before presenting.', ['doctor']),
  warning('role-token-overrides-structure', 'hint', 'Slide {1} takes the role “{2}” you set rather than the divider role its child headings imply.', 'Remove the role trigger if this heading should divide the talk.'),
  warning('section-only-trigger-level', 'warning', 'Trigger “{2}” only applies to ## sections, but it appears on heading level {3}.', 'Move the trigger to a ## section heading.', ['strip-badge', 'inspector', 'doctor']),
  warning('section-timer-unparsed', 'warning', 'Section timer could not be read: {payload}.', 'Use a supported duration such as 10m.'),
  warning('sim-context-empty', 'warning', 'Slide {payload} has a context-retrieval turn with no sources; it is left out.', 'Put one source per line under context-retrieval:, or remove the label.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-empty', 'warning', 'The chat or terminal fence on slide {payload} is empty; the window is drawn with no conversation.', 'Write the conversation or the shell session inside the fence.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-extra-fence', 'warning', 'Slide {payload} has a second chat or terminal fence; only the first is drawn.', 'Move the second fence to its own slide.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-fence-tag-mismatch', 'hint', 'Slide {payload} has a chat fence under the terminal layout; its lines are read as shell lines.', 'Use {chat}, {chat-lanes} or {terminal-agent} for labelled turns, or write shell lines.', ['inspector', 'doctor']),
  warning('sim-no-fence', 'warning', 'Slide {payload} uses a chat or terminal layout but has no chat or terminal fence.', 'Add a fenced block marked chat or terminal under the layout line.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-option-ignored', 'hint', 'Slide {1}: the option {2} does not apply here and was ignored.', 'Remove the option, or use it on a layout that takes it.', ['inspector', 'doctor']),
  warning('sim-results-without-call', 'warning', 'Slide {payload} has tool results with no tool call before them; they are shown on their own.', 'Put a tool-call: turn before the tool-results: turn it belongs to.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-text-before-label', 'warning', 'Slide {payload} has text before the first label; it is not shown.', 'Start the fence with user:, bot: or another label, or delete the stray text.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-turn-unknown-kind', 'warning', 'Slide {1} has an unsupported chat row kind: {2}. Its text is shown in a labelled fallback.', 'Choose user, answer, thought, tool-call, tool-result, status or files.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-turn-invalid-header', 'warning', 'Slide {1} has a malformed turn header; its source is shown as text.', 'Write turn kind "Label": body on one line.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-turn-duplicate-field', 'warning', 'Slide {1} repeats a turn field: {2}.', 'Keep one detail block; the Markup tab retains the original source.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-turn-object-unsupported', 'warning', 'Slide {1} has an object block in a chat row. Reply objects are not supported.', 'Keep this row as literal text, or move the object to its own slide.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-turn-unresolved-ref', 'warning', 'Slide {1} refers to a chat row not yet introduced: {2}.', 'Use an earlier row id in this simulation.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-turn-duplicate-id', 'warning', 'Slide {1} repeats a chat row id: {2}.', 'Give each introduced row a unique id.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-turn-ref-kind', 'warning', 'Slide {1} refers to a row of the wrong kind: {2}.', 'Status updates reference a status; tool results reference a tool call.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-turn-duplicate-option', 'warning', 'Slide {1} repeats a turn option: {2}.', 'Keep one value for each option.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-turn-invalid-open', 'warning', 'Slide {1} has an invalid row open value: {2}.', 'Use open=on or open=off.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-turn-option-unsupported', 'warning', 'Slide {1} has an unsupported row option: {2}.', 'Use open, id, ref or state. Panels and reply objects come later.', ['strip-badge', 'inspector', 'doctor']),
  warning('sim-unknown-label', 'warning', 'Slide {1} has a line starting {2}: that is not a label here; it is kept as text. Did you mean {3}:?', 'Use one of user, bot, model-reasoning, context-retrieval, tool-call or tool-results, or indent the line to keep it as text.', ['strip-badge', 'inspector', 'doctor']),
  warning('statement-unknown', 'warning', 'Unknown statement variant: {payload}.', 'Choose a registered statement variant.'),
  warning('text-too-long', 'warning', 'Text on this slide cannot fit at the readable minimum.', 'Shorten it, split the slide or move detail to notes.', ['strip-badge', 'inspector', 'doctor']),
  warning('timer-threshold-clamped', 'warning', 'The deck sets “{1}” to {2} minutes, later than warn-at ({3}); it was brought back to {3}.', 'Set urgent-at below warn-at so the two thresholds do not invert.'),
  warning('timer-threshold-unreadable', 'warning', 'Presenter clock threshold “{1}” could not be read: {2}.', 'Use a whole number of minutes before the deadline.'),
  warning('title-style-unknown', 'warning', 'Unknown title slide style: {payload}.', 'Choose a title style offered by Deck settings.'),
  warning('trigger-conflict', 'warning', 'Conflicting trigger values: {payload}.', 'Keep one value for this trigger.', ['strip-badge', 'inspector', 'doctor']),
  warning('unknown-image-type', 'warning', 'Slide {1} uses an unsupported image type: {2}.', 'Convert the image to PNG, JPEG, GIF, SVG or WebP.'),
  warning('unknown-liststyle', 'warning', 'Unknown list style: {payload}.', 'Choose a registered list style.'),
  warning('unknown-trigger', 'error', 'Unknown trigger: {payload}.', 'Choose a trigger from the layout and option registers.', ['strip-badge', 'inspector', 'doctor']),
  warning('unresolved-trigger', 'error', 'Unresolved trigger: {payload}.', 'Register the token or fix it — the Layout Doctor lists every occurrence.', ['strip-badge', 'inspector', 'doctor']),
  warning('video-asset-only', 'hint', 'Slide {1} video stays as an external asset: {2}.', 'Keep the video beside shared exports and verify its poster.', ['doctor'])
]

const warningById = new Map(WARNING_REGISTRY.map((entry) => [entry.id, entry]))

export function warningDefinition(rawWarning) {
  const id = String(rawWarning).split(':', 1)[0]
  return warningById.get(id) ?? null
}

export function formatWarning(rawWarning) {
  const raw = String(rawWarning)
  const [id, ...parts] = raw.split(':')
  const definition = warningById.get(id)
  if (!definition) return raw
  const payload = parts.join(':')
  const message = definition.message
    .replaceAll('{payload}', payload)
    .replace(/\{(\d+)\}/g, (_match, index) => parts[Number(index) - 1] ?? '')
  // text-too-long carries how much too tall the slide is at the type floor: `text-too-long:<slide>:<percent>`.
  const tooTall = id === 'text-too-long' ? textTooTallPercent(raw) : null
  return `${message}${tooTall ? ` Too tall by ${tooTall}%.` : ''} ${definition.remedy}`.trim()
}

/** The estimated percentage by which a `text-too-long:<slide>:<percent>` warning's text is too tall, or null. */
export function textTooTallPercent(rawWarning) {
  const parts = String(rawWarning).split(':')
  if (parts[0] !== 'text-too-long') return null
  const percent = Number(parts[parts.length - 1])
  return parts.length > 2 && Number.isFinite(percent) && percent > 0 ? Math.round(percent) : null
}

export function warningsForSurface(rawWarnings, surface) {
  if (!Array.isArray(rawWarnings)) return []
  const output = []
  for (const rawWarning of rawWarnings) {
    const definition = warningDefinition(rawWarning)
    // Future compiler codes must remain visible and harmless until parity adds their definition.
    if (!definition || definition.surfaces.includes(surface)) output.push(formatWarning(rawWarning))
  }
  return output
}

/** Like warningsForSurface, but keeps id + severity so surfaces can style errors distinctly. */
export function warningBadgesForSurface(rawWarnings, surface) {
  if (!Array.isArray(rawWarnings)) return []
  const output = []
  for (const rawWarning of rawWarnings) {
    const definition = warningDefinition(rawWarning)
    if (!definition || definition.surfaces.includes(surface)) {
      output.push({
        id: definition?.id ?? String(rawWarning).split(':', 1)[0],
        severity: definition?.severity ?? 'warning',
        text: formatWarning(rawWarning)
      })
    }
  }
  return output
}
