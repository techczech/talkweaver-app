import { isMarkdownFenceClosingLine, parseMarkdownFenceOpeningLine } from '../../compiler/scripts/lib/03-object-token.mjs'
import { readSlides } from './insert-section.ts'
import { researchLinks } from './research-links.ts'
import { researchDirectory, resolveResearchPath, type ResearchUse } from './research.ts'

export function researchUsageKey(file: string, mac: boolean): string {
  const path = file.replaceAll('\\', '/')
  return mac ? path.toLowerCase() : path
}

/** Index the live outline once, including notes. Links in code examples are not usage. */
export function researchUsesByFile(outline: string, outlinePath: string, slideLines: readonly (number | null)[] = [], resolveLink = (path: string): string | null => resolveResearchPath(researchDirectory(outlinePath), path)): ReadonlyMap<string, ResearchUse[]> {
  const byFile = new Map<string, ResearchUse[]>()
  for (const [index, slide] of readSlides(outline).slides.entries()) {
    const slideLine = slide.line + 1
    const number = slideLines.indexOf(slideLine)
    const found = new Set<string>()
    let fence: ReturnType<typeof parseMarkdownFenceOpeningLine> = null
    for (const text of [slide.content, slide.notes]) {
      fence = null
      for (const line of text.split('\n')) {
        if (fence) {
          if (isMarkdownFenceClosingLine(line, fence)) fence = null
          continue
        }
        fence = parseMarkdownFenceOpeningLine(line)
        if (fence) continue
        for (const link of researchLinks(line)) {
          const file = resolveLink(link.path)
          if (!file || found.has(file)) continue
          found.add(file)
          const use = { file: outlinePath, line: slideLine, text: line.trim().slice(0, 300), slideLine, slideTitle: slide.title, slideNumber: number >= 0 ? number + 1 : index + 1 }
          const existing = byFile.get(file)
          if (existing) existing.push(use)
          else byFile.set(file, [use])
        }
      }
    }
  }
  return byFile
}

export function canonicalResearchUses(uses: ReadonlyMap<string, ResearchUse[]>, paths: ReadonlyArray<readonly [string, string]>, mac: boolean): ReadonlyMap<string, ResearchUse[]> {
  const byFile = new Map<string, Map<number, ResearchUse>>()
  for (const [raw, path] of paths) {
    const key = researchUsageKey(path, mac)
    const matches = byFile.get(key) ?? new Map<number, ResearchUse>()
    for (const use of uses.get(raw) ?? []) matches.set(use.slideLine, use)
    byFile.set(key, matches)
  }
  return new Map([...byFile].map(([key, matches]) => [key, [...matches.values()].sort((a, b) => a.slideLine - b.slideLine)]))
}
