import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

/** Use the same marker bytes as the bundled worker, including its bundled search bridge. */
export function loadBuiltPreviewMarker(workerPath) {
  const source = readFileSync(workerPath, 'utf8')
  const binding = source.match(/\b(\w+)\.markSlidePreviewHtml\(/)?.[1]
  const importLine = source.split('\n').find(line => line.startsWith(`const ${binding} = require(`))
  const chunk = importLine?.match(/require\("(\.\/chunks\/[^"]+\.js)"\)/)?.[1]
  if (!chunk) throw new Error('Cannot locate the built preview marker in the compile worker')
  const { markSlidePreviewHtml } = createRequire(workerPath)(chunk)
  if (typeof markSlidePreviewHtml !== 'function') throw new Error('The built compile worker’s chunk does not export its preview marker')
  return markSlidePreviewHtml
}
