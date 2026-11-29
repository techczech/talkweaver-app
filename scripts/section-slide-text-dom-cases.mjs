import { strict as assert } from 'node:assert'

const title = 'Word jako vzdělávací technika'
export const sectionSlideTextFixture = [
  '---', 'outline_version: 2', 'title: Slide text heading fixture', 'auto_title_slide: true', 'auto_thanks_slide: true', '---',
  '', '## Earlier section', '{id=earlier}', '',
  '### Previous slide', '{id=previous}', '', 'Previous body.', '',
  '### Učitel dodá text, rozhodne a výsledek zkontroluje', '{iconlist} {id=title-delete}', '',
  '- Dodá text {icon=file-text}', '  - Vybere ukázku', '- Rozhodne {icon=check}', '  - Určí postup',
  '- Zkontroluje výsledek {icon=eye}', '  - Ověří smysl', '',
  '### ' + title, '{media} {id=gov2i}', '',
  '![First screenshot](beds.png "First caption")', '![Second screenshot](beds.png)', '![Third screenshot](beds.png)', '',
  '### Blank body', '{id=blank-body}', '### Later slide', '{id=later}', '', 'Later body.', '',
  '## Flat A', '{id=flat-a}', '', '## Flat B', '{id=flat-b}', '', '### Flat child', '{id=flat-child}', '', 'Child body.', '',
  '## Later section', '{id=later-section}', '',
  '### Fieldwork', '{id=fieldwork}', '', '- Field notes', '',
  '#### Field report', '{id=field-report}', '', 'Report body.', ''
]

export async function checkSectionSlideText(page) {
  const panel = page.locator('.workspace-slide-text')
  const input = panel.locator('.cm-content')
  const stage = page.frameLocator('.workspace-slide-stage iframe[title="Slide preview"]')
  const images = stage.locator('section.slide.active[data-id="gov2i"] img[alt$="screenshot"]')
  const slideImageWithAlt = alt => stage.locator('section.slide.active[data-id="gov2i"]').getByAltText(alt)
  const pictures = panel.locator('[data-slide-text-object="picture"]')
  const doc = () => page.evaluate(() => window.editorView().state.doc.toString())
  const rows = () => page.evaluate(() => window.compiledRows.map(row => row.slide_id))
  const select = name => page.locator('[data-slides-organizer] button').getByText(name, { exact: true }).click()
  const pauseUntil = text => page.waitForFunction(text => window.editorView().state.doc.toString() === text, text)
  const undo = async () => { await input.focus(); await page.keyboard.press('ControlOrMeta+z') }
  const command = detail => page.evaluate(detail => window.dispatchEvent(new CustomEvent('tw-workspace-command', { detail })), detail)

  await page.waitForFunction(() => window.compiledRows?.some(row => row.slide_id === 'gov2i'))
  await panel.waitFor()
  await select(title)
  await panel.getByText(title, { exact: true }).waitFor()
  await images.nth(2).waitFor().catch(async error => {
    const active = await stage.locator('.slide.active').first().getAttribute('data-id', { timeout: 1500 }).catch(() => null)
    console.error('Active fixture slide:', active, 'Slide text:', await panel.innerText())
    throw error
  })
  const before = await doc()
  const beforeRows = await rows()
  const heading = '### ' + title
  const titleLine = before.slice(0, before.indexOf(heading)).split('\n').length
  const place = (wording, offset) => input.evaluate((_node, { wording, offset }) => {
    const view = window.editorView()
    const at = view.state.doc.toString().indexOf(wording)
    if (at < 0) throw new Error('Missing title')
    view.focus()
    view.dispatch({ selection: { anchor: at + offset } })
  }, { wording, offset })
  const caret = () => input.evaluate(() => {
    const { doc, selection } = window.editorView().state
    return doc.lineAt(selection.main.head).number
  })
  for (const shortcut of ['Enter', 'Shift+Enter']) {
    for (const offset of [4, 12, heading.length]) {
      await place(heading, offset)
      await page.keyboard.press(shortcut)
      assert.equal(await doc(), before, shortcut + ' preserves the title, all heading levels, IDs and images')
      assert.deepEqual(await rows(), beforeRows)
      assert.ok(await caret() > titleLine + 1, shortcut + ' lands under the Trigger line')
    }
  }
  await place(heading, 12)
  const handled = await input.evaluate(node => !node.dispatchEvent(new InputEvent('beforeinput', {
    inputType: 'insertParagraph', bubbles: true, cancelable: true
  })))
  assert.equal(handled, true, 'direct platform input is handled as Return')
  assert.equal(await doc(), before)
  assert.ok(await caret() > titleLine + 1)
  const titleBox = await panel.getByText(title, { exact: true }).boundingBox()
  assert.ok(titleBox)
  await page.mouse.click(titleBox.x + 2, titleBox.y + titleBox.height / 2)
  await page.keyboard.press('Enter')
  assert.equal(await doc(), before, 'Return after a title start click keeps all heading bytes')
  assert.ok(await caret() > titleLine + 1)
  await place(heading, 12)
  await input.evaluate(() => {
    const dom = window.editorView().contentDOM
    dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))
    dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }))
    dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }))
  })
  assert.equal(await doc(), before)
  assert.equal(await caret(), titleLine, 'IME confirmation keeps the caret in the title')
  await input.evaluate((_node, wording) => {
    const view = window.editorView()
    const from = view.state.doc.toString().indexOf(wording)
    view.dispatch({ changes: { from, to: from + wording.length, insert: '## ' + wording.slice(4) + '\n{id=4zhsa}\n\n### ' },
      userEvent: 'input.type' })
  }, heading)
  assert.equal(await doc(), before, 'the writer refuses a split that would steal the original heading text')
  console.log('PASS Slide text Enter and Shift+Enter preserve the title, heading levels, IDs and screenshot row')

  await select('Blank body')
  await place('### Blank body', 4)
  await page.keyboard.press('Enter')
  assert.match(await doc(), /### Blank body\n\{id=blank-body\}\n(?:- )?\n### Later slide/)
  await undo()
  await pauseUntil(before)

  await select(title)
  const changeKind = async (label, choice) => {
    await panel.getByRole('button', { name: label }).click()
    await page.getByRole('menuitemradio', { name: choice }).click()
  }
  const slideKind = kind => panel.getByRole('button', { name: 'Slide kind: ' + kind })
  await changeKind('Slide kind: Slide', /Make it a section/)
  await slideKind('Section').waitFor()
  await images.nth(2).waitFor()
  await panel.getByText(title, { exact: true }).waitFor()
  await pictures.nth(2).waitFor()
  assert.equal(await pictures.count(), 3)
  assert.deepEqual(await pictures.locator('.tw-obj-step').allTextContents(),
    ['First caption', 'Second screenshot', 'Third screenshot'])
  assert.equal(await pictures.locator('img').count(), 3)
  await pictures.filter({ hasText: 'First caption' }).getByRole('button', { name: 'Move down' }).click()
  await images.first().and(slideImageWithAlt('Second screenshot')).waitFor()
  await undo()
  await images.first().and(slideImageWithAlt('First screenshot')).waitFor()

  await pictures.filter({ hasText: 'Second screenshot' }).click()
  await page.keyboard.press('Delete')
  await pictures.filter({ hasText: 'Second screenshot' }).waitFor({ state: 'detached' })
  await images.first().and(slideImageWithAlt('First screenshot')).waitFor()
  await images.nth(1).and(slideImageWithAlt('Third screenshot')).waitFor()
  await images.nth(2).waitFor({ state: 'detached' })
  await undo()
  await images.nth(2).waitFor()
  await input.focus()
  await input.evaluate(node => {
    window.acceptPicturePaste = true
    const data = new DataTransfer()
    data.items.add(new File(['synthetic picture'], 'beds.png', { type: 'image/png' }))
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await pictures.nth(3).waitFor()
  await stage.locator('section.slide.active[data-id="gov2i"] img').nth(3).waitFor()
  await undo()
  await pictures.nth(3).waitFor({ state: 'detached' })
  await changeKind('Slide kind: Section', /Make it an ordinary slide/)
  await slideKind('Slide').waitFor()
  assert.match(await doc(), /^### Word jako vzdělávací technika$/m)
  await undo()
  await slideKind('Section').waitFor()
  assert.match(await doc(), /^## Word jako vzdělávací technika$/m)
  await undo()
  await pauseUntil(before)
  await changeKind('Slide kind: Slide', /Make it a subsection/)
  await slideKind('Subsection').waitFor()
  await images.nth(2).waitFor()
  await pictures.nth(2).waitFor()
  assert.equal(await pictures.count(), 3)
  await undo()
  await pauseUntil(before)
  await select('Previous slide')
  await panel.getByText('Previous body.', { exact: true }).waitFor()
  await stage.locator('.slide.active[data-id="previous"] .layout-statement').getByText('Previous body.').waitFor()
  await select('Fieldwork')
  await stage.locator('.slide.active[data-id="fieldwork"]').getByText('Field notes').waitFor()
  await panel.locator('.cm-line').filter({ hasText: 'Field notes' }).waitFor()
  assert.equal(await slideKind('Subsection').count(), 1)
  await select('Earlier section')
  await command('previous-slide')
  await stage.locator('.slide.active[data-id="deck-title"]').waitFor()
  await panel.getByRole('button', { name: 'Edit talk details' }).waitFor()
  await select('Field report')
  await command('next-slide')
  await stage.locator('.slide.active[data-id="deck-thanks"]').waitFor()
  await panel.getByRole('button', { name: 'Edit talk details' }).waitFor()

  console.log('PASS section picture removal and both kind changes preserve the picture sources and are undoable')

  await select('Flat A')
  await slideKind('Slide').click()
  await page.getByRole('menuitemradio', { name: /This slide will open a section of its own/ }).waitFor()
  await page.keyboard.press('Escape')
  await select('Flat B')
  const flatBefore = await doc()
  await changeKind('Slide kind: Section', /Make it an ordinary slide/)
  await page.getByText('Changing this slide would also change the kind or number of other slides.', { exact: true }).waitFor()
  assert.equal(await doc(), flatBefore)

  const deletionTitle = 'Učitel dodá text, rozhodne a výsledek zkontroluje'
  const original = '### ' + deletionTitle
  await select(deletionTitle)
  await panel.getByText(deletionTitle, { exact: true }).waitFor()
  const beforeTitleEdit = await doc()
  const idsBeforeTitleEdit = await rows()
  await place(original, 12)
  await input.evaluate(node => {
    const data = new DataTransfer()
    data.setData('text/plain', 'A title\nA second line')
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await page.getByText('The slide title takes one line. Paste multiple lines into the slide body.', { exact: true }).waitFor()
  assert.equal(await doc(), beforeTitleEdit)
  const titleSelection = (selectAll = false) => input.evaluate((_node, { original, selectAll }) => {
    const view = window.editorView()
    const start = view.state.doc.toString().indexOf(original)
    view.focus()
    view.dispatch({ selection: { anchor: start + 4, head: selectAll ? view.state.doc.length : start + original.length } })
    const { from, to } = view.state.selection.main
    return view.state.doc.sliceString(from, to)
  }, { original, selectAll })
  const verifyTitle = async wording => {
    const expected = beforeTitleEdit.replace(original, '### ' + wording)
    assert.equal(await doc(), expected, 'only the title wording changed')
    await page.waitForFunction(text => window.compiledFixture === text && window.savedFixture === text, expected)
    assert.deepEqual(await rows(), idsBeforeTitleEdit, 'compiled slide count, identity and order stay the same')
    await stage.locator('.slide.active[data-id="title-delete"]').getByText('Vybere ukázku').waitFor()
    if (!wording) await panel.getByText('Untitled slide', { exact: true }).waitFor().catch(async error => {
      console.error('Slide text for the unnamed fixture:', await panel.innerText())
      throw error
    })
  }
  for (const shortcut of ['Backspace', 'Delete', 'ControlOrMeta+x', 'x']) {
    assert.equal(await titleSelection(), deletionTitle)
    await page.keyboard.press(shortcut)
    await verifyTitle(shortcut === 'x' ? 'x' : '')
    if (shortcut === 'Backspace') {
      await page.keyboard.press('Backspace')
      await verifyTitle('')
    }
    await undo()
    await pauseUntil(beforeTitleEdit)
    await page.waitForFunction(text => window.compiledFixture === text, beforeTitleEdit)
  }
  assert.equal(await titleSelection(true), deletionTitle, 'a title-origin selection stops before the Trigger and body')
  await place(original, 12)
  await page.keyboard.press('ControlOrMeta+a')
  assert.equal(await input.evaluate(() => {
    const { doc, selection } = window.editorView().state
    return doc.sliceString(selection.main.from, selection.main.to)
  }), deletionTitle)
  await page.keyboard.press('Backspace')
  await verifyTitle('')
  await undo()
  await pauseUntil(beforeTitleEdit)
  await input.evaluate((_node, original) => {
    const view = window.editorView()
    const source = view.state.doc.toString()
    view.dispatch({ changes: { from: source.indexOf(original), to: source.indexOf('### ' + 'Word jako vzdělávací technika') },
      userEvent: 'delete.selection' })
  }, original)
  assert.equal(await doc(), beforeTitleEdit, 'an ordinary editor transaction cannot remove a slide')
  await input.evaluate(() => {
    const view = window.editorView()
    const from = view.state.doc.toString().indexOf('- Dodá text')
    view.dispatch({ changes: { from, insert: '```\n' }, userEvent: 'input.paste' })
  })
  assert.equal(await doc(), beforeTitleEdit, 'an edit that hides later slide headings in an unclosed fence is refused')
  await place(original, 12)
  await command('delete-slide')
  await page.waitForFunction(() => !window.compiledRows.some(row => row.slide_id === 'title-delete'))
  assert.deepEqual(await rows(), idsBeforeTitleEdit.filter(id => id !== 'title-delete'), 'the explicit command removes only the active slide')
  console.log('PASS deleting, cutting and replacing the selected title keep the slide, its ID and every body line')
}
