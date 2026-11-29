import type { TableAction, TableCommandId } from '../../../shared/objects/table-commands.ts'
import type { TableCell, TableEdit } from '../../../shared/objects/table-edits.ts'
import type { ResolveLegacyTableIcon } from '../../../../compiler/scripts/lib/table-markup.mjs'

export type ObjectEditorCommitContext = 'interactive' | 'teardown'
export type ObjectEditorCommitResult =
  | { ok: true }
  | { ok: false; reason: string }
/**
 * A structured editor may replace the WHOLE block instead of its body: a code card whose language
 * changed (its opening line), or whose body needs a longer fence (both marker lines). The planner still
 * refuses a stale or unparseable result.
 */
type TableHeaderEdit = Extract<TableAction, { type: 'headers' }>
type GridEdit = TableEdit | TableHeaderEdit
export type ObjectEditorCommitOptions = { wholeBlock?: string; tableToPipe?: true; tableHeaders?: TableHeaderEdit }
export type ObjectEditorApi = {
  preflight(source: string, options?: ObjectEditorCommitOptions): ObjectEditorCommitResult
  commit(source: string, context: ObjectEditorCommitContext, options?: ObjectEditorCommitOptions): ObjectEditorCommitResult
  tableHistory?(direction: 'undo' | 'redo', cell: TableCell): boolean
  runTableCommand?(id: TableCommandId): void
  /** Present for object cards (ADR-0042): close the editor and write nothing. */
  discard?(): void
}
export type TableGrid = {
  state(): { cell: TableCell; anchor: DOMRect; icon: string | null; pendingIcon?: Promise<string | null> }
  prepareLegacyIcons?(edit: TableEdit): Promise<ResolveLegacyTableIcon> | null
  edit(edit: TableEdit, resolveLegacyIcon?: ResolveLegacyTableIcon): { cell: TableCell; apply(): void; restore(): void } | null
  focus(cell: TableCell): void
}
export type TableGridTarget = ReturnType<TableGrid['state']> & {
  apply(edit: GridEdit): Promise<TableCell | null>
  focus(): void
}
export type MountedEditor = {
  element: HTMLElement
  serialise(): string
  focus(): void
  onEscape?(): boolean
  destroy?(): void
  tableGrid?: TableGrid
  /** The structured editor's own refusal (for example a row that would split into two turns), else null. */
  refusal?(source: string): string | null
  /** Whole-block replacement the structured editor asks for (ObjectEditorCommitOptions). */
  commitOptions?(source: string): ObjectEditorCommitOptions | undefined
}
export type ShellCheatSheet = {
  isShortcut(event: KeyboardEvent): boolean
  request(anchor: HTMLElement): void
  isFinishShortcut?(event: KeyboardEvent): boolean
  isLeaveShortcut?(event: KeyboardEvent): boolean
  /** The effective (rebindable) chord of a registered command, for keys inside object editors. */
  matches?(event: KeyboardEvent, shortcutId: string): boolean
}

export type MountSourceEditor = (source: string, className?: string, label?: string) => MountedEditor

export function textareaEditor(source: string, className = 'oe-markup', label?: string): MountedEditor {
  const area = document.createElement('textarea')
  area.className = className
  area.value = source
  area.spellcheck = false
  if (label) area.setAttribute('aria-label', label)
  return { element: area, serialise: () => area.value, focus: () => area.focus() }
}

export function mountShell(options: {
  kind: string
  editor: MountedEditor
  markup?: MountSourceEditor
  editorLabel?: string
  editorDisabledTitle?: string
  parseEditor?(source: string): MountedEditor | null
  foot: string
  disclosure?: string
  api: ObjectEditorApi
  cheatSheet?: ShellCheatSheet
}): HTMLElement {
  const shell = document.createElement('div')
  shell.className = 'oe'
  shell.tabIndex = -1
  const head = document.createElement('div')
  head.className = 'oe-head'
  const kind = document.createElement('span')
  kind.className = 'oe-kind'
  kind.textContent = options.kind
  const tabs = document.createElement('div')
  tabs.className = 'oe-tabs'
  const surfaces = document.createElement('div')
  surfaces.className = 'oe-surface'
  let active = options.editor
  const initialSource = active.serialise()
  const initialOptions = JSON.stringify(options.editor.commitOptions?.(initialSource))
  let api = options.api
  const note = document.createElement('div')
  note.className = 'oe-parse-note'
  note.role = 'status'
  note.textContent = ''
  note.hidden = true
  const setActive = (
    mounted: MountedEditor,
    button: HTMLButtonElement
  ): void => {
    active.element.replaceWith(mounted.element)
    active.destroy?.()
    active = mounted
    note.hidden = true
    tabs.querySelectorAll('button').forEach((item) => item.classList.toggle('on', item === button))
    mounted.focus()
  }
  if (options.markup) {
    const editorTab = document.createElement('button')
    editorTab.type = 'button'
    editorTab.textContent = options.editorLabel ?? 'Editor'
    if (options.editorDisabledTitle) {
      editorTab.disabled = true
      editorTab.title = options.editorDisabledTitle
    }
    const markupTab = document.createElement('button')
    markupTab.type = 'button'
    markupTab.textContent = 'Markup'
    editorTab.className = 'on'
    editorTab.addEventListener('click', () => {
      if (!options.parseEditor || active === options.editor) return
      const parsed = options.parseEditor(active.serialise())
      if (!parsed) {
        note.textContent = `This markup cannot be parsed as a ${options.editorLabel?.toLowerCase() ?? 'visual editor'} yet. Fix it here; your text is unchanged.`
        note.hidden = false
        return
      }
      options.editor = parsed
      setActive(parsed, editorTab)
    })
    markupTab.addEventListener('click', () => {
      if (!options.markup || active !== options.editor) return
      setActive(options.markup(active.serialise()), markupTab)
    })
    tabs.append(editorTab, markupTab)
  }
  if (options.disclosure) {
    shell.classList.add('oe-notes')
    const collapse = document.createElement('button')
    collapse.type = 'button'
    collapse.className = 'workspace-notes-toggle tw-notes-disclosure'
    collapse.setAttribute('aria-label', options.disclosure)
    collapse.setAttribute('aria-expanded', 'true')
    const chevron = document.createElement('span')
    chevron.className = 'tw-notes-chevron'
    collapse.append(chevron, kind)
    collapse.addEventListener('click', () => {
      if (!hasDraft()) {
        commit()
        return
      }
      note.textContent = 'Choose Done to save your changes or Discard to close without saving.'
      note.hidden = false
    })
    head.append(collapse)
  } else {
    head.append(kind, tabs)
  }
  surfaces.append(active.element, note)
  const foot = document.createElement('div')
  foot.className = 'oe-foot'
  const hint = document.createElement('span')
  hint.className = 'grow'
  hint.textContent = options.foot
  const done = document.createElement('button')
  done.type = 'button'
  done.className = 'oe-done'
  done.innerHTML = '✓ Done <kbd>⌘↵</kbd>'
  const controller = new AbortController()
  let finished = false
  const dispose = (): void => {
    controller.abort()
    active.destroy?.()
  }
  const showRefusal = (reason: string): void => {
    shell.classList.remove('oe-commit-refused')
    void shell.offsetWidth
    shell.classList.add('oe-commit-refused')
    note.textContent = `This edit was not saved: ${reason}. Your text is still here.`
    note.hidden = false
  }
  const commitOptions = (source: string): ObjectEditorCommitOptions | undefined => options.editor.commitOptions?.(source)
  const editorRefusal = (source: string): ObjectEditorCommitResult | null => {
    const reason = active === options.editor ? options.editor.refusal?.(source) ?? null : null
    return reason ? { ok: false, reason } : null
  }
  const preflightTeardown = (): ObjectEditorCommitResult => {
    if (finished || (active.tableGrid && !hasDraft())) return { ok: true }
    const source = active.serialise()
    const result = editorRefusal(source) ?? api.preflight(source, commitOptions(source))
    if (!result.ok) showRefusal(result.reason)
    return result
  }
  const commit = (
    context: ObjectEditorCommitContext = 'interactive',
    tableHeaders?: TableHeaderEdit
  ): ObjectEditorCommitResult => {
    if (finished) return { ok: true }
    if (context === 'teardown' && active.tableGrid && !hasDraft()) {
      finished = true
      dispose()
      return { ok: true }
    }
    finished = true
    const source = active.serialise()
    const result = editorRefusal(source) ?? api.commit(source, context, tableHeaders ? { ...commitOptions(source), tableHeaders } : commitOptions(source))
    if (!result.ok) {
      finished = false
      showRefusal(result.reason)
      return result
    }
    dispose()
    return result
  }
  const controlledShell = shell as HTMLElement & {
    __twHasDraft?: () => boolean
    __twCommit?: (context?: ObjectEditorCommitContext) => ObjectEditorCommitResult
    __twPreflightTeardown?: () => ObjectEditorCommitResult
    __twRetargetApi?: (next: ObjectEditorApi) => void
    __twDiscard?: () => void
    __twDispose?: () => void
    __twFocusCell?: (cell: TableCell) => void
    __twTableTarget?: () => TableGridTarget | null
  }
  const hasDraft = () => !finished && (active.serialise() !== initialSource || JSON.stringify(commitOptions(active.serialise())) !== initialOptions)
  controlledShell.__twHasDraft = hasDraft
  controlledShell.__twCommit = (context = 'teardown') => commit(context)
  controlledShell.__twPreflightTeardown = preflightTeardown
  controlledShell.__twRetargetApi = (next) => { api = next }
  controlledShell.__twDispose = dispose
  controlledShell.__twFocusCell = cell => active.tableGrid?.focus(cell)
  controlledShell.__twTableTarget = () => {
    const grid = active.tableGrid
    if (finished || !grid) return null
    const target = grid.state()
    return {
      ...target,
      apply: async edit => {
        const atTarget = () => {
          if (finished || active.tableGrid !== grid) return false
          const now = grid.state().cell
          return now.row === target.cell.row && now.column === target.cell.column
        }
        if (!atTarget()) return null
        const returnToCell = () => {
          const focused = document.activeElement
          if (atTarget() && (focused === document.body || shell.contains(focused))) grid.focus(target.cell)
          return null
        }
        if (edit.type === 'headers') return commit('interactive', edit).ok ? target.cell : returnToCell()
        const pending = grid.prepareLegacyIcons?.(edit)
        const before = pending ? active.serialise() : null
        const resolve = pending ? await pending : undefined
        if (pending && (!atTarget() || active.serialise() !== before)) return returnToCell()
        const change = grid.edit(edit, resolve)
        if (!change) return returnToCell()
        if ((edit.type === 'row' || edit.type === 'column') && edit.action === 'delete') {
          const original = active.serialise()
          const confirmed = await confirmTableDeletion(shell, edit.type, controller.signal)
          if (!confirmed || !atTarget() || active.serialise() !== original) return returnToCell()
        }
        change.apply()
        const result = commit()
        if (result.ok) return change.cell
        change.restore()
        return null
      },
      focus: () => { if (!finished && active.tableGrid === grid) grid.focus(target.cell) },
    }
  }
  done.addEventListener('click', () => commit())
  foot.append(hint)
  // Discard (object cards, ADR-0042): restores nothing because nothing was written; closes the editor.
  const discard = (): void => {
    if (finished || !api.discard) return
    finished = true
    dispose()
    api.discard()
  }
  if (api.discard) {
    const discardButton = document.createElement('button')
    discardButton.type = 'button'
    discardButton.className = 'oe-discard'
    discardButton.textContent = 'Discard'
    discardButton.title = 'Close without saving these changes'
    discardButton.addEventListener('click', discard)
    foot.append(discardButton)
  }
  foot.append(done)
  controlledShell.__twDiscard = discard
  shell.append(head, surfaces, foot)
  const handleShortcut = (event: KeyboardEvent): void => {
    if (active.tableGrid && !hasDraft()) {
      const direction = options.cheatSheet?.matches?.(event, 'editor.undo') ? 'undo'
        : options.cheatSheet?.matches?.(event, 'editor.redo') ? 'redo' : null
      if (direction && api.tableHistory?.(direction, active.tableGrid.state().cell)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
    }
    if (options.cheatSheet?.isShortcut(event)) {
      event.preventDefault()
      event.stopPropagation()
      options.cheatSheet.request(shell)
      return
    }
    const finish = options.cheatSheet?.isFinishShortcut
      ? options.cheatSheet.isFinishShortcut(event)
      : event.key === 'Enter' && (event.metaKey || event.ctrlKey)
    if (finish) {
      event.preventDefault()
      event.stopPropagation()
      commit()
      return
    }
    if (api.discard && options.cheatSheet?.matches?.(event, 'editor.object-discard')) {
      event.preventDefault()
      event.stopPropagation()
      discard()
      return
    }
    if (event.key === 'Escape' && active.onEscape?.() === true) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    const leave = options.cheatSheet?.isLeaveShortcut
      ? options.cheatSheet.isLeaveShortcut(event)
      : event.key === 'Escape'
    if (leave) {
      event.preventDefault()
      event.stopPropagation()
      commit()
      return
    }
  }
  // Finish/leave take precedence over CodeMirror (which binds Mod-Enter to insert a blank line).
  shell.addEventListener('keydown', (event) => {
    if (active.element.classList.contains('oe-markdown')) handleShortcut(event)
  }, { capture: true })
  shell.addEventListener('keydown', (event) => {
    if (!(event.target as Element | null)?.closest?.('dialog')) handleShortcut(event)
    event.stopPropagation()
  })
  for (const type of ['keyup', 'keypress', 'beforeinput', 'input', 'mousedown', 'click', 'dblclick'] as const) {
    shell.addEventListener(type, (event) => event.stopPropagation())
  }
  document.addEventListener(
    'mousedown',
    (event) => {
      const target = event.target
      if (active.tableGrid && (target as Element | null)?.closest?.('[data-actions-here], [data-command-menu], [data-plain-icon-picker]')) return
      if (!shell.contains(target as Node)) commit()
    },
    { capture: true, signal: controller.signal }
  )
  window.addEventListener('blur', () => commit(), { signal: controller.signal })
  queueMicrotask(() => active.focus())
  return shell
}

function confirmTableDeletion(shell: HTMLElement, axis: 'row' | 'column', signal: AbortSignal): Promise<boolean> {
  if (shell.querySelector('dialog[open]')) return Promise.resolve(false)
  const dialog = document.createElement('dialog')
  dialog.className = 'tw-agent-dialog tge-delete-dialog'
  const label = `Delete this ${axis}?`
  dialog.setAttribute('aria-label', label)
  const heading = document.createElement('h2')
  heading.textContent = label
  const actions = document.createElement('form')
  actions.method = 'dialog'
  actions.className = 'tw-agent-actions'
  const cancel = document.createElement('button')
  cancel.className = 'toolbar-btn'
  cancel.value = 'cancel'
  cancel.textContent = 'Cancel'
  cancel.autofocus = true
  const remove = document.createElement('button')
  remove.className = 'toolbar-btn'
  remove.value = 'delete'
  remove.textContent = `Delete ${axis}`
  actions.append(cancel, remove)
  dialog.append(heading, actions)
  shell.append(dialog)
  return new Promise(resolve => {
    const abort = () => {
      dialog.remove()
      resolve(false)
    }
    signal.addEventListener('abort', abort, { once: true })
    dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', abort)
      dialog.remove()
      resolve(dialog.returnValue === 'delete')
    }, { once: true })
    dialog.showModal()
  })
}
