import { readOutlineSlides, slideEffectiveAttrs, type OutlineSlide } from './feedback-accept.ts'
import { editFrontmatterText, parseFrontmatterPairs } from './frontmatter-editor.ts'

const sampleText = (value: string): string => value.replace(/\s+/g, ' ').trim().slice(0, 120)
const heading = (slide: OutlineSlide): string =>
  sampleText(slide.text.split('\n')[0].replace(/^#+\s+/, '').replace(/\s*\{[^{}]*\}/g, ''))

/** Title strip gets neighbouring headings for its pills, with only the selected slide drawn. */
export function talkDesignSamples(outline: string, title: string) {
  const read = readOutlineSlides(outline)
  const settings = parseFrontmatterPairs(outline)
  const visible = read.slides.filter(slide => slide.level >= 3 && !slide.container && !slide.folded && !slide.opensSection)
  const opening = visible.find(slide => {
    const attrs = slideEffectiveAttrs(read, slide)
    return attrs.layout === 'title' || attrs.role === 'opening'
  })
  const talkTitle = sampleText(settings.find(pair => pair.key === 'title')?.value || title || 'Talk title')
  const openingTitle = opening ? heading(opening) || talkTitle : talkTitle
  const common = [
    { key: 'outline_version', value: '2' },
    { key: 'auto_title_slide', value: 'false' },
    { key: 'auto_thanks_slide', value: 'false' },
    ...settings.filter(pair => ['palette', 'font'].includes(pair.key)).map(pair => ({ ...pair, value: sampleText(pair.value) }))
  ]
  const credits = settings.filter(pair => ['subtitle', 'series', 'event', 'date', 'author', 'affiliation', 'title_style'].includes(pair.key))
    .map(pair => ({ ...pair, value: sampleText(pair.value) }))
  const theme = editFrontmatterText('### ' + openingTitle + '\n{title}{role=opening}{id=talk-theme-sample}\n',
    [...common, { key: 'title', value: talkTitle }, ...credits])

  let selected: OutlineSlide | undefined
  let body: string[] = []
  for (const slide of visible) {
    const attrs = slideEffectiveAttrs(read, slide)
    if (slide === opening || (attrs.layout && attrs.layout !== 'list' && attrs.layout !== 'text')) continue
    const lines = read.lines.slice(slide.start + 1, slide.end)
      .filter((line, index) => !read.notes.has(slide.start + 1 + index) && line.trim() !== '' && !/^\s*\{/.test(line))
      .map(line => line.trim().replace(/^[-*+]\s+/, ''))
    if (!heading(slide) || lines.length === 0 || lines.length > 3 ||
        lines.some(line => line.length > 95 || /^[0-9]{4}\b/.test(line) || /[\[\]<>\x60{}]/.test(line))) continue
    selected = slide
    body = lines
    break
  }
  const contentTitle = selected ? heading(selected) : 'Content title'
  const siblings = visible.filter(slide => slide !== selected && slide !== opening).slice(0, 2).map(heading).filter(Boolean)
  const section = read.slides.filter(slide => slide.level === 2 && (!selected || slide.start < selected.start)).at(-1)
  const titles = editFrontmatterText([
    '## ' + (section ? heading(section) || 'Overview' : 'Overview'),
    '', '### ' + (siblings[0] || 'Introduction'), '{list}{id=talk-title-previous}', '',
    '### ' + contentTitle, '{list}{title=top}{id=talk-title-sample}', '', ...body, '',
    '### ' + (siblings[1] || 'Discussion'), '{list}{id=talk-title-next}', ''
  ].join('\n'), common)
  return {
    theme: { text: theme, id: 'talk-theme-sample' },
    titles: { text: titles, id: 'talk-title-sample', line: selected?.line ?? visible[0]?.line ?? null }
  }
}
