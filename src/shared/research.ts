import { lexMarkdownBlocksWith } from '../../compiler/scripts/lib/03-markdown-lexer-core.mjs'
import { parseMarkdownFenceOpeningLine, isMarkdownFenceClosingLine } from '../../compiler/scripts/lib/03-object-token.mjs'

/** The read-only research seam shared by IPC, agents and the two research surfaces. */
export type ResearchScope = 'talk' | 'research' | 'everything'
export const RESEARCH_SCOPES: readonly ResearchScope[] = ['talk', 'research', 'everything']
export const RESEARCH_SCOPE_LABELS = { talk: 'This talk', research: 'All research', everything: 'Everything' } as const
export interface ResearchArtefact { file: string; name: string; type: 'image' | 'html' | 'text'; data?: string }
export interface ResearchUse { file: string; line: number; text: string; slideLine: number; slideTitle: string; slideNumber?: number }
export interface ResearchItem {
  file: string
  project: string
  projectTitle: string
  title: string
  kind: string
  created: string
  prompt: string
  sources: string[]
  by: string
  body: string
  preview: string
  artefacts: ResearchArtefact[]
  /** Main compares canonical paths, so renderer views also work through talk aliases. */
  inCurrentTalk?: boolean
  /** Archive results carry Scout's passage, rather than reading arbitrary files outside open vaults. */
  archive?: boolean
}
export type ResearchFailure = { ok: false; error: { code: string; message: string } }
export type ResearchListResult = { ok: true; items: ResearchItem[]; skipped: number; limited: boolean } | ResearchFailure
export type ResearchUsedResult = { ok: true; uses: ResearchUse[]; skipped: number } | ResearchFailure
export interface ResearchListInput { talkDir: string; file?: string }
export interface ResearchSearchInput { talkDir: string; query: string; scope: ResearchScope; requestId?: string }
export interface ResearchUsedInput { talkDir: string; file: string; requestId?: string }

export const researchLabel = (value: string): string => value.replace(/[\r\n]/g, ' ').replace(/[\[\]\\]/g, '\\$&')
export const researchDestination = (value: string): string => value.split('/').map(p => encodeURIComponent(p)).join('/')
const slash = (path: string): string => path.replaceAll('\\', '/')
export const researchDirectory = (file: string): string => slash(file).split('/').slice(0, -1).join('/')
export function resolveResearchPath(folder: string, path: string): string | null {
  try {
    const decoded = decodeURIComponent(path.split(/[?#]/, 1)[0])
    if (/^(?![a-z]:\/)[a-z][a-z\d+.-]*:|^\/\/|[\\\0]/i.test(decoded)) return null
    const parts = (/^(?:[a-z]:)?\//i.test(decoded) ? decoded : slash(folder) + '/' + decoded).split('/')
    const resolved: string[] = []
    for (const part of parts) {
      if (part === '..' && resolved.length > 1) resolved.pop()
      else if (part !== '.') resolved.push(part)
    }
    return resolved.join('/')
  } catch { return null }
}
export function researchRelativePath(folder: string, file: string): string {
  const source = slash(folder).split('/'), target = slash(file).split('/')
  while (source.length && target.length && source[0] === target[0]) { source.shift(); target.shift() }
  return researchDestination([...source.map(() => '..'), ...target].join('/')).replace(/\(/g, '%28').replace(/\)/g, '%29')
}
export function researchReference(item: ResearchItem, folder = item.project): string {
  return `[Research: ${researchLabel(item.title)}](${researchRelativePath(folder, item.file)})`
}
export const researchWebUrl = (source: string): string | undefined => {
  const value = source.replace(/^url:/i, '').trim()
  if (/^https?:\/\/[^\s<>]+$/i.test(value)) {
    try { const url = new URL(value); if (!url.username && !url.password) return value } catch { /* not a URL */ }
  }
  return undefined
}
export const researchSourceMarkdown = (source: string): string => {
  const url = researchWebUrl(source)
  if (url) return `[Source](${url.replaceAll('(', '%28').replaceAll(')', '%29')})`
  const label = researchSourceLabel(source).replace(/^\s*(?:(?:#+|:{3,})\s*)+/, '').trim()
  return label ? `Source: ${researchLabel(label).replace(/<!--/g, '&lt;!--')}` : ''
}
export const researchTitle = (title: string): string => researchLabel(title.trim()).replace(/<!--/g, '&lt;!--').replace(/}$/, '}\u200b')
export function researchQuoteSource(cite: string, sources: readonly string[]): string {
  const url = sources.map(researchWebUrl).find(Boolean)
  const name = cite.trim() || (url ? 'Source' : sources[0] ? researchSourceLabel(sources[0]) : '')
  if (!url || /https?:\/\//i.test(name)) return name
  return `[${name.replace(/[\[\]]/g, '')}](${url.replaceAll('(', '%28').replaceAll(')', '%29')})`
}
export function researchSlideNotes(item: ResearchItem, folder: string, source?: string): string {
  const sources = [...new Set([...(source ? [source] : []), ...item.sources])]
  const reference = item.archive ? [] : [researchReference(item, folder)]
  return [':::notes', ...sources.map(researchSourceMarkdown).filter(Boolean), ...reference, ':::'].join('\n')
}
/** Rewrite the prose and leave fenced examples intact. */
function mapProse(markdown: string, map: (line: string) => string): string {
  let fence: ReturnType<typeof parseMarkdownFenceOpeningLine> = null
  return markdown.split('\n').map(line => {
    if (fence) { if (isMarkdownFenceClosingLine(line, fence)) fence = null; return line }
    const opening = parseMarkdownFenceOpeningLine(line)
    if (opening) { fence = opening; return line }
    return map(line)
  }).join('\n')
}
function researchBody(item: ResearchItem): string {
  const rebase = (path: string): string => /^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(path) || path.startsWith('research/') ? path : `research/${path}`
  let body = mapProse(item.body.trim(), line => line.replace(/^#{1,6}\s+/, '').replace(/(!?\[[^\]]*\]\()([^\s)]+)(\))/g, (_all, before: string, path: string, after: string) => `${before}${rebase(path)}${after}`)
    .replace(/^(\[(?:Embed|Simulation):\s*)(.+?)(\])$/gim, (_all, before: string, path: string, after: string) => `${before}${rebase(path)}${after}`))
  for (const artefact of item.artefacts) {
    const name = artefact.file.split(/[\\/]/).at(-1) ?? artefact.name
    if (body.includes(name) || body.includes(encodeURIComponent(name))) continue
    const path = researchDestination(`research/${name}`)
    if (artefact.type === 'image') body += `\n\n![${researchLabel(item.title)}](${path})`
    else if (artefact.type === 'html') body += `\n\n[Embed: ${path}]`
  }
  return body
}
export function researchInsertText(item: ResearchItem): string {
  return `${researchBody(item)}\n\nSource: ${item.sources.map(researchSourceLabel).join('; ') || item.title}\n\n${researchReference(item)}\n`
}
export function researchSlideText(item: ResearchItem): string {
  const body = researchBody(item)
  const lines = body.split('\n')
  const blocks = lexMarkdownBlocksWith(lines, () => null)
  const quotes = blocks.filter(block => block.type === 'quote')
  for (const quote of quotes.reverse()) {
    const end = (quote.sourceLines as number[])[1]
    const cite = researchQuoteSource(String(quote.cite ?? ''), item.sources)
    if (cite && cite !== quote.cite) {
      const [start] = quote.sourceLines as number[]
      const paragraphs = (quote.paragraphs as string[]).join('\n>\n> ')
      lines.splice(start, end - start + 1, `> ${paragraphs}\n— ${cite}`)
    }
  }
  const layout = blocks.length && blocks.every(block => block.type === 'quote') ? '\n{quote}' : ''
  return `## ${researchTitle(item.title)}${layout}\n\n${lines.join('\n')}\n\n${researchSlideNotes(item, item.project)}\n`
}
export const RESEARCH_DRAG_TYPE = 'application/x-talkweaver-research'

/** Display provenance without exposing Scout's internal passage identifier. */
export function researchSourceLabel(source: string): string {
  if (/^(?:url:)?https?:\/\//i.test(source)) return source.replace(/^url:/, '')
  if (source.startsWith('scout:')) {
    const match = /^scout:([^:]+):(.+):(\d+)(?::\d+)?$/.exec(source)
    return match ? `${match[1].replace(/[-_]/g, ' ')} · ${match[2].split(/[\\/]/).at(-1)} · line ${match[3]}` : 'Archive passage'
  }
  return source.replace(/^file:/, '').split(/[\\/]/).at(-1) || 'Source file'
}

export type ResearchWriteOp = 'rename' | 'kind' | 'delete' | 'move' | 'copy' | 'insertHere'
export interface ResearchWriteInput {
  op: ResearchWriteOp; file: string; title?: string; kind?: string; destination?: string
  renameSlug?: boolean; preview?: boolean; confirmation?: string
}
export type ResearchWriteResult = { ok: true; file: string; uses?: ResearchUse[]; uncheckedOutlines?: string[]; confirmation?: string } | ResearchFailure
