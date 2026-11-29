import { Annotation, Facet, StateEffect, StateField } from '@codemirror/state'

/** Markdown leaves speaker notes in the editor's source text. */
export const editNotesAsSource = Facet.define<boolean, boolean>({
  combine: values => values.includes(true)
})

/** A write whose result must be exactly the text given: a disk version adopted, a save's stamped text
 *  adopted, a planned whole-text rewrite put in as a minimal change, and an object's own planned write
 *  (its Delete, its card actions, deleting a comment). The object source guard (field.ts) leaves these
 *  alone: the buffer has to equal that text byte for byte. */
export const exactTextWrite = Annotation.define<boolean>()

export const setOpenObjectBlock = StateEffect.define<{ from: number; to: number } | null>({
  map(value, mapping) {
    return value
      ? {
        from: mapping.mapPos(value.from, -1),
        to: mapping.mapPos(value.to, 1)
      }
      : null
  }
})

export const setRawObjectBlock = StateEffect.define<{ from: number; raw: boolean }>({
  map(value, mapping) {
    return { ...value, from: mapping.mapPos(value.from, -1) }
  }
})

/** Expanded/collapsed is session chrome (ADR-0042): never written to the outline. */
export const setExpandedObjectBlock = StateEffect.define<{ from: number; expanded: boolean }>({
  map(value, mapping) {
    return { ...value, from: mapping.mapPos(value.from, -1) }
  }
})

/** Temporarily show the source under a search match. Editing still goes through the object guards. */
export const revealObjectSearchSource = StateEffect.define<{ from: number; to: number } | null>()
export const objectSearchSource = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(revealObjectSearchSource)) return effect.value
    if (transaction.docChanged) return null
    const head = transaction.selection?.main.head
    if (value && head != null && (head < value.from || head > value.to)) return null
    return value
  }
})
