import { lexMarkdownBlocksWith } from '../../../../compiler/scripts/lib/03-markdown-lexer-core.mjs'
import { blankHtmlComments } from '../../../../compiler/scripts/lib/html-comments.mjs'
import { editorIconKey } from '../../../shared/plain-view-compiler-facts.ts'

type ListNode = { text: string; children: ListNode[] }
export type PreviewList = { items: string[]; children: ListNode[][] }

/** Read only the object draft, using the same list grammar as the slide. */
export function previewList(source: string): PreviewList | undefined {
  const blocks = lexMarkdownBlocksWith(previewSourceLines(source), editorIconKey)
  if (blocks.some(block => block.type !== 'list')) return
  const [list] = blocks
  if (list) return { items: list.items as string[], children: list.children as ListNode[][] }
}

export function previewSourceLines(source: string): string[] {
  return blankHtmlComments(source).replace(/\r\n/g, '\n').split('\n')
}
