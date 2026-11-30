import { lexMarkdownBlocksWith } from '../../compiler/scripts/lib/03-markdown-lexer-core.mjs'
import { isVideoEmbedUrl } from '../../compiler/scripts/lib/02-triggers-layout.mjs'
import { CAPTURE_VIEWS_MARKER, captureMarkupLine, embedLinePageUrl, slideCaptureMarkup } from '../../compiler/scripts/lib/live-page-capture-markup.mjs'
import { researchDirectory, researchLabel, researchQuoteSource, researchSlideNotes, researchTitle, researchWebUrl, resolveResearchPath, type ResearchArtefact, type ResearchItem } from './research.ts'

export interface ResearchListEntry { text: string; ordered?: boolean; children?: ResearchListEntry[] }

export type ResearchPart =
  | { kind: 'quote'; text: string; cite: string; paragraphs?: string[]; literal?: boolean }
  | { kind: 'link'; target: string; text: string; embedded?: boolean; artefact?: ResearchArtefact }
  | { kind: 'picture'; target: string; text: string; caption?: string; artefact?: ResearchArtefact }
  | { kind: 'table'; markdown: string; header: string[]; rows: string[][] }
  | { kind: 'list'; markdown: string; items: ResearchListEntry[]; ordered: boolean }
  | { kind: 'text'; text: string; format?: 'heading' | 'code'; literal?: boolean }

export const researchPartLabels = { quote: 'quote', link: 'web page', picture: 'picture', table: 'table', list: 'points', text: 'text' } as const

function artefactFor(item: ResearchItem, target: string): ResearchArtefact | undefined {
  const adjacent = resolveResearchPath(researchDirectory(item.file), target)
  const fromTalk = target.startsWith('research/') ? resolveResearchPath(item.project, target) : null
  return item.artefacts.find(artefact => {
    const file = artefact.file.replaceAll('\\', '/')
    return file === adjacent || file === fromTalk
  })
}

const markdownLink = /!?\[((?:\\.|[^\]\\])*)\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^\n]*?["'])?\s*\)/g

export function researchParts(item: ResearchItem): ResearchPart[] {
  const lines = item.body.split(/\r?\n/)
  const parts: ResearchPart[] = []
  const used = new Set<ResearchArtefact>()
  const media = (kind: 'picture' | 'link', target: string, text: string, caption?: string, embedded = false): void => {
    const artefact = artefactFor(item, target)
    if (artefact) used.add(artefact)
    if (kind === 'picture') parts.push({ kind, target, text, caption, artefact })
    else parts.push({ kind, target, text: text || artefact?.name || '', embedded, artefact })
  }
  const prose = (text: string, format?: 'heading'): void => {
    const addText = (value: string): void => {
      const content = value.trim()
      if (!content) return
      const links = [...content.matchAll(markdownLink)].filter(match => !match[0].startsWith('!'))
      const webLinks = links.filter(match => researchWebUrl(match[2] ?? match[3]) || artefactFor(item, match[2] ?? match[3])?.type === 'html')
      if (webLinks.length !== 1 || webLinks[0][0] !== content) parts.push({ kind: 'text', text: content, format })
      for (const link of webLinks) media('link', link[2] ?? link[3], link[1])
    }
    let after = 0
    for (const match of text.matchAll(markdownLink)) {
      if (!match[0].startsWith('!')) continue
      addText(text.slice(after, match.index))
      media('picture', match[2] ?? match[3], match[1])
      after = match.index + match[0].length
    }
    addText(text.slice(after))
  }
  try {
    for (const block of lexMarkdownBlocksWith(lines, () => null)) {
      const type: string = block.type
      const [start, end] = (block.sourceLines ?? []) as number[]
      const markdown = lines.slice(start, end + 1).join('\n')
      if (type === 'quote') parts.push({ kind: 'quote', text: String(block.text ?? ''), paragraphs: block.paragraphs as string[], cite: String(block.cite ?? '') })
      else if (type === 'image') media('picture', String(block.src ?? ''), String(block.alt ?? ''), typeof block.caption === 'string' ? block.caption : undefined)
      else if (type === 'embed') media('link', String(block.resourceUrl ?? block.src ?? ''), '', undefined, /^(?:\s*\[(?:Embed|Simulation):|https?:)/i.test(markdown) || !markdown)
      else if (type === 'table') parts.push({ kind: 'table', markdown, header: block.header as string[], rows: block.rows as string[][] })
      else if (type === 'list') parts.push({ kind: 'list', markdown, items: (block.items as string[]).map((text, i) => ({ text, children: (block.children as ResearchListEntry[][] | undefined)?.[i] })), ordered: block.ordered === true })
      else if (type === 'code') parts.push({ kind: 'text', text: String(block.text ?? ''), format: 'code' })
      else if (type !== 'capture-views') prose(String(block.text ?? markdown).replace(/^#{1,6}\s+/, ''), type === 'subheading' ? 'heading' : undefined)
    }
  } catch {
    parts.push({ kind: 'text', text: item.body, format: 'code' })
  }
  for (const artefact of item.artefacts) {
    if (used.has(artefact)) continue
    if (artefact.type === 'image') parts.push({ kind: 'picture', target: artefact.file, text: item.title, artefact })
    if (artefact.type === 'html') parts.push({ kind: 'link', target: artefact.file, text: artefact.name, embedded: true, artefact })
    if (artefact.type === 'text' && artefact.data) parts.push({ kind: 'text', text: artefact.data, format: 'code' })
  }
  const referenced = new Set(parts.flatMap(part => part.kind === 'link' ? [part.target] : []))
  for (const source of item.sources) {
    const url = researchWebUrl(source)
    if (url && !referenced.has(url)) {
      referenced.add(url)
      parts.push({ kind: 'link', target: url, text: '' })
    }
  }
  return parts
}

export type ResearchSavedView = { image: string; capturedAt: string; mode?: 'page' }

export interface ResearchSlideMedia {
  ref?: string
  views?: readonly ResearchSavedView[]
  firstViewFailed?: true
}

export async function researchPageMedia(text: string, url: string, deps: {
  earlierViews(): Promise<{ ok: true; views: ResearchSavedView[] } | { ok: false }>
  firstView?(pageUrl: string): Promise<ResearchSavedView | null>
}): Promise<ResearchSlideMedia> {
  const key = embedLinePageUrl(`[Embed: ${url}]`)
  if (!key) return {}
  for (const page of slideCaptureMarkup(text.split('\n')).pages) {
    if (page.pageUrl !== key) continue
    const view = page.captures.find(entry => entry.savedView)
    if (view) return { views: [{ image: view.src, capturedAt: '', ...(view.alt.startsWith('Entire page') ? { mode: 'page' } : {}) }] }
  }
  const earlier = await deps.earlierViews().catch(() => null)
  if (earlier?.ok && earlier.views.length) return { views: earlier.views.slice(0, 1) }
  if (!deps.firstView || isVideoEmbedUrl(url)) return {}
  if (!earlier?.ok) return { firstViewFailed: true }
  try {
    const first = await deps.firstView(key)
    return first ? { views: [first] } : { firstViewFailed: true }
  } catch { return { firstViewFailed: true } }
}

export const literalResearchText = (value: string): string => {
  // A zero-width space breaks Markdown delimiters without changing the selected words on the slide.
  const inline = value.replace(/<!--|[\[\]`*_]|==|\+\+|~~/g, delimiter => delimiter[0] + '\u200b' + delimiter.slice(1))
  return /^(?:[>#:{~!\-]|\?{3}|\d+[.)]\s|https?:\/\/)/i.test(inline) ? '\u200b' + inline : inline
}
const safeInline = (value: string): string => value.replace(/<!--/g, '&lt;!--')
const plainParagraph = (value: string): string => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).join(' ')

export function researchSelectionTable(header: string[], rows: string[][]): ResearchPart {
  const rowLine = (row: string[]): string => '| ' + row.map(cell => literalResearchText(cell.replace(/\s*\r?\n\s*/g, ' ')).replaceAll('|', '\\|')).join(' | ') + ' |'
  const separator = '| ' + header.map(() => '---').join(' | ') + ' |'
  return { kind: 'table', header, rows, markdown: [rowLine(header), separator, ...rows.map(rowLine)].join('\n') }
}

export function researchPartSlide(item: ResearchItem, part: ResearchPart, folder: string, media: ResearchSlideMedia = {}): string {
  const code = part.kind === 'text' && part.format === 'code'
  const layout = code ? 'code' : { quote: 'quote', link: 'media', picture: 'media', table: 'table', list: 'list', text: 'statement' }[part.kind]
  let body: string
  if (part.kind === 'quote') {
    const cite = researchQuoteSource(safeInline(part.cite), item.sources)
    const words = (part.paragraphs ?? [part.text]).map(paragraph => part.literal ? literalResearchText(plainParagraph(paragraph)) : safeInline(paragraph)).join('\n>\n> ')
    body = `> ${words}${cite ? '\n— ' + cite : ''}`
  } else if (part.kind === 'link') {
    const address = media.ref ?? researchWebUrl(part.target)
    if (!address) throw new Error('This page could not be copied into the talk.')
    const views = media.views?.map(view => captureMarkupLine(view.image, view.capturedAt, view.mode)) ?? []
    body = [`[Embed: ${address}]`, ...(views.length ? [CAPTURE_VIEWS_MARKER, ...views] : [])].join('\n')
  } else if (part.kind === 'picture') {
    const ref = media.ref ?? researchWebUrl(part.target)
    if (!ref) throw new Error('This picture could not be copied into the talk.')
    const alt = researchLabel(part.text).replace(/[\[\]]/g, '')
    const caption = part.caption?.replace(/[\r\n"]/g, ' ')
    body = `![${alt}](${ref.replaceAll('(', '%28').replaceAll(')', '%29')}${caption ? ' "' + caption + '"' : ''})`
  } else if (part.kind === 'list' || part.kind === 'table') {
    body = safeInline(part.markdown)
  } else if (code) {
    let longest = 2
    for (const match of part.text.matchAll(/`+/g)) longest = Math.max(longest, match[0].length)
    const fence = '`'.repeat(longest + 1)
    body = `${fence}\n${part.text.replaceAll('\r\n', '\n')}\n${fence}`
  } else {
    const value = plainParagraph(part.text)
    body = part.literal || /^(?:[:]{3}|\?{3}|#)/.test(value) ? literalResearchText(value) : safeInline(value)
  }
  const source = part.kind === 'link' || part.kind === 'picture' ? researchWebUrl(part.target) : undefined
  return [`### ${researchTitle(item.title)}`, `{${layout}}`, '', body, '', researchSlideNotes(item, folder, source)].join('\n')
}
