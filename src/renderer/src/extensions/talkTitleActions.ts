import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { editFrontmatterText, type FrontmatterPair } from '../../../shared/frontmatter-editor.ts'
import { talkHeading, withTalkHeading, splitTalkTitle, SPLIT_TALK_TITLE_LABEL } from '../../../shared/title-subtitle.ts'
import { replaceDocTransaction } from '../lib/replaceDocTransaction.ts'

export const TALK_TITLES_RECONCILED = 'tw-talk-titles-reconciled'

export function titleValues(state: EditorState, pairs: readonly FrontmatterPair[]) {
  return {
    saved: pairs.find(pair => pair.key === 'title')?.value.trim() ?? '',
    subtitle: pairs.find(pair => pair.key === 'subtitle')?.value.trim() ?? '',
    heading: talkHeading(state.doc.toString())?.title ?? ''
  }
}

type TitleValues = ReturnType<typeof titleValues>

export function talkTitleActions(
  view: EditorView, values: TitleValues, read: () => TitleValues
): HTMLElement {
  const actions = document.createElement('div')
  actions.className = 'cm-talk-title-actions'
  const addText = (tag: 'strong' | 'span', text: string, parent = actions) => {
    const node = document.createElement(tag)
    node.textContent = text
    parent.appendChild(node)
  }
  const perform = (transform: (current: string) => string, reconcile = false) => {
    const now = read()
    if (now.saved !== values.saved || now.heading !== values.heading || now.subtitle !== values.subtitle) return
    const current = view.state.doc.toString()
    const next = transform(current)
    const spec = replaceDocTransaction(current, next, { ownUndoStep: true })
    if (!spec) return
    view.dispatch(spec)
    if (view.state.doc.toString() === next) {
      if (reconcile) window.dispatchEvent(new Event(TALK_TITLES_RECONCILED))
      view.focus()
    }
  }
  const button = (parent: HTMLElement, label: string, action: () => void) => {
    const node = document.createElement('button')
    node.type = 'button'
    node.className = 'toolbar-btn'
    node.textContent = label
    node.addEventListener('click', action)
    parent.appendChild(node)
  }
  if (values.saved && values.heading && values.saved !== values.heading) {
    const notice = document.createElement('div')
    notice.className = 'cm-talk-title-notice'
    actions.appendChild(notice)
    addText('strong', 'The saved title and heading differ. The cover slide uses the saved title.', notice)
    for (const [source, title] of [['Saved title', values.saved], ['Heading in the text', values.heading]]) {
      const row = document.createElement('div')
      row.className = 'cm-talk-title-choice'
      notice.appendChild(row)
      addText('span', source, row)
      button(row, `Use "${title}" everywhere`, () => perform(text =>
        source === 'Saved title' ? withTalkHeading(text, title) : editFrontmatterText(text, [{ key: 'title', value: title }]), true))
    }
  }
  const split = splitTalkTitle(values.saved || values.heading)
  if (split) {
    const subtitleEdit = { key: 'subtitle', value: split.subtitle }
    button(actions, SPLIT_TALK_TITLE_LABEL, () => perform(text => values.saved
      ? editFrontmatterText(withTalkHeading(text, split.title, values.saved), [{ key: 'title', value: split.title }, subtitleEdit])
      : editFrontmatterText(withTalkHeading(text, split.title), [subtitleEdit])))
    if (values.subtitle && values.subtitle !== split.subtitle) {
      addText('span', `Replaces the subtitle with "${split.subtitle}".`)
    }
  }
  return actions
}
