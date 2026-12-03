import { readYamlScalarText } from '../../compiler/scripts/lib/simple-yaml.mjs'
import { plainTalkTitle } from '../shared/plain-title.ts'
import { escapeAttr } from '../shared/html-escape.ts'

/** The `title:` in the outline's frontmatter, read from the content being presented (it may be unsaved). */
export function frontmatterTitle(content: string | undefined): string {
  if (!content?.startsWith('---')) return ''
  const end = content.indexOf('\n---', 3)
  const block = end === -1 ? content.slice(3, 4096) : content.slice(3, end)
  const m = block.match(/^title:[ \t]*(.+)$/m)
  if (!m) return ''
  return readYamlScalarText(m[1]).trim()
}

/**
 * The talk's own title for the deck metadata and the presenter window. The compiler receives the
 * file slug as its fallback title. The authored title comes from the outline's frontmatter.
 * The generated opening slide ('deck-title') is a fallback that can be absent.
 */
export function authoredTalkTitle(slides: ReadonlyArray<{ id?: unknown; title?: unknown }> | undefined, content?: string): string {
  const fromFrontmatter = frontmatterTitle(content)
  if (fromFrontmatter) return plainTalkTitle(fromFrontmatter)
  const opening = slides?.find((slide) => slide.id === 'deck-title')
  return typeof opening?.title === 'string' ? plainTalkTitle(opening.title) : ''
}

/** Native window and Window menu label. Keep the existing filename label for every role. */
export function presentWindowTitle(mode: string | undefined, filename: string, talkTitle: string): string {
  if (mode === 'presenter') return ['TalkWeaver Presenter', talkTitle, filename].filter(Boolean).join(' — ')
  return `TalkWeaver ${mode === 'audience' ? 'Audience' : 'Presentation'} — ${filename}`
}

/** Returns the compiled HTML with the title replaced, or the HTML untouched when the talk has no authored title. */
export function withTalkTitle(html: string, title: string): string {
  if (!title) return html
  const text = escapeAttr(title)
  let next = html.replace(/<meta\s+name=["']deck-title["'][^>]*>/i, () => `<meta name="deck-title" content="${text}">`)
  next = next.replace(/<title[^>]*>[\s\S]*?<\/title>/i, () => `<title>${text}</title>`)
  return next
}
