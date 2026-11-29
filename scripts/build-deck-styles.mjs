import { randomUUID } from 'node:crypto'
import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  deckStylesheetPaths, presenterTemplateOutput, presenterTemplateSource, PresenterTemplateError, readPresenterTemplate
} from '../compiler/scripts/lib/presenter-template.mjs'
import { renderTemplateWithShortcutHelp } from './build-shortcut-help.mjs'
import postcss from 'postcss'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const stylesDir = join(repo, 'compiler/assets/styles')
const compiler = join(repo, 'compiler')
const sourcePath = join(compiler, presenterTemplateSource)
const outputPath = join(compiler, presenterTemplateOutput)
const marker = '/*DECK_STYLES*/'
const endMarker = '/*END_DECK_STYLES*/'
const chartPreviewPath = join(repo, 'src/renderer/src/chart-preview.generated.css')
const chartStyles = [
  'layouts/charts.css', 'skin/charts.css', 'skin/zz-scene-stats-chart-table.css', 'overrides.css',
  'skin/zz-x-ocean-00-tokens.css', 'skin/zz-x-ocean-10-layouts.css', 'skin/zz-x-ocean-40-pie.css',
  'skin/zz-x-ocean-50-readability.css', 'skin/zz-x-ocean-70-section-colours.css', 'skin/zz-x-ocean-80-palettes.css'
]

export function layoutModulesInRegistryOrder() {
  const registry = readFileSync(join(repo, 'src/shared/layout-registry/entries.ts'), 'utf8')
  const modules = [...registry.matchAll(/cssModule:\s*'([^']+)'/g)].map((match) => match[1])
  return [...new Set(modules)]
}

export function buildDeckStyles(files = deckStylesheetPaths(stylesDir)) {
  const blocks = []
  let sequence = 0

  for (const file of files) {
    const root = postcss.parse(readFileSync(file, 'utf8').replaceAll('\r\n', '\n'), { from: file })
    let pendingOrder = null
    for (const node of root.nodes) {
      const match = node.type === 'comment' && node.text.match(/^\s*@order\s+(\d{4})\s*$/)
      if (match) {
        pendingOrder = Number(match[1])
        continue
      }
      blocks.push({
        order: pendingOrder ?? Number.POSITIVE_INFINITY,
        sequence: sequence++,
        css: `${node.raws.before ?? ''}${node.toString()}`.replace(/url\(['"]?\.\.\/\.\.\/fonts\/([^)'"]+)['"]?\)/g, (_, name) => `url(data:font/woff2;base64,${readFileSync(join(repo, 'compiler/assets/fonts', name)).toString('base64')})`)
      })
      pendingOrder = null
    }
    if (root.raws.after) {
      blocks.push({ order: Number.POSITIVE_INFINITY, sequence: sequence++, css: root.raws.after })
    }
  }

  blocks.sort((a, b) => a.order - b.order || a.sequence - b.sequence)
  return blocks.map((block) => block.css).join('')
}

export function renderTemplateWithDeckStyles(template) {
  const start = template.indexOf(marker)
  const end = template.indexOf(endMarker)
  if (start < 0 || end < start) throw new Error(`Template must contain ${marker} and ${endMarker}`)
  return `${template.slice(0, start + marker.length)}${buildDeckStyles()}${template.slice(end)}`
}

function currentTemplate() {
  try {
    return readPresenterTemplate()
  } catch (error) {
    if (error instanceof PresenterTemplateError || error.code === 'ENOENT') return null
    throw error
  }
}

export async function writeDeckStyles() {
  writeChartPreviewStyles()
  const source = readFileSync(sourcePath, 'utf8').replaceAll('\r\n', '\n')
  const next = await renderTemplateWithShortcutHelp(renderTemplateWithDeckStyles(source))
  if (next === currentTemplate()) return outputPath
  // Both generators publish a complete file. Parallel readers never see a half-written deck.
  writeGenerated(outputPath, next)
  return outputPath
}

function writeChartPreviewStyles() {
  const next = `/* Generated from the slide stylesheets by build-deck-styles.mjs. */\n@scope (.oe-chart-preview) {\n${buildDeckStyles(chartStyles.map(file => join(stylesDir, file)))}\n}\n`
  try { if (readFileSync(chartPreviewPath, 'utf8') === next) return } catch (error) { if (error.code !== 'ENOENT') throw error }
  writeGenerated(chartPreviewPath, next)
}

function writeGenerated(path, content) {
  const temporary = `${path}.${randomUUID()}.tmp`
  const fd = openSync(temporary, 'wx')
  try {
    try { writeFileSync(fd, content) } finally { closeSync(fd) }
    renameSync(temporary, path)
  } catch (error) {
    unlinkSync(temporary)
    throw error
  }
}

export async function ensurePresenterTemplate() {
  if (currentTemplate() === null) return writeDeckStyles()
  writeChartPreviewStyles()
  return outputPath
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const generate = process.argv.includes('--ensure') ? ensurePresenterTemplate : writeDeckStyles
  generate().then((path) => console.log(`deck styles and shortcut help → ${path}`)).catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
