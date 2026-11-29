import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

type CompiledDeck = { thumbnailHashes?: unknown; fullHtml?: unknown }
type RepairedSlide = { index: number; id: string }

/** The hashes cover the rendered sections and deck shell. The companions travel separately. */
export async function loadCompiledSlidesSignature(compilerDir: string): Promise<(deck: CompiledDeck, repaired?: RepairedSlide) => string | null> {
  // These readers import compiler code that loads assets relative to its own module on disk.
  const [{ extractSlideScript }, { extractQuoteSources }] = await Promise.all([
    import(pathToFileURL(join(compilerDir, 'lib/04-html-extraction.mjs')).href) as Promise<typeof import('../../compiler/scripts/lib/04-html-extraction.mjs')>,
    import(pathToFileURL(join(compilerDir, 'lib/quote-forms-static.mjs')).href) as Promise<typeof import('../../compiler/scripts/lib/quote-forms-static.mjs')>
  ])
  return ({ thumbnailHashes, fullHtml }, repaired) => {
    if (!Array.isArray(thumbnailHashes) || !thumbnailHashes.length ||
        !thumbnailHashes.every(hash => typeof hash === 'string') ||
        typeof fullHtml !== 'string' || !fullHtml) return null
    const script = extractSlideScript(fullHtml)
    const quotes = extractQuoteSources(fullHtml)
    if (!repaired) return JSON.stringify([thumbnailHashes, script, quotes])
    if (!thumbnailHashes[repaired.index]) return null
    const omit = (payload: object) => Object.fromEntries(Object.entries(payload).filter(([key]) => key !== repaired.id))
    return JSON.stringify([repaired, thumbnailHashes.filter((_hash, index) => index !== repaired.index), omit(script), omit(quotes)])
  }
}
