import { JSDOM } from 'jsdom'
import { bareUrlAt, segmentInlineSource } from '../../compiler/scripts/lib/00-inline-protection.mjs'
import { displayWebAddress } from '../../compiler/scripts/lib/address-display.mjs'
import { escapeHtml } from '../../compiler/scripts/lib/00-html.mjs'

// Compare rendered structure after removing only the allowed address presentation differences.
// Keep every pre-existing destination separately, even when its anchor becomes plain text here.
export function linkDisplaySignature(html) {
  const section = JSDOM.fragment(html).firstElementChild
  const links = new Map()
  for (const link of section.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href')
    links.set(href, (links.get(href) ?? 0) + 1)
    if (link.getAttribute('rel') === 'noopener noreferrer') link.setAttribute('rel', 'noopener')
    const isWeb = /^https?:\/\//i.test(href)
    const bare = displayWebAddress(href)
    const text = link.textContent
    const isAddressLabel = (isWeb || href.startsWith('mailto:')) && !link.hasAttribute('class') &&
      (text === href || text === bare || text === href.replace(/^(?:https?:\/\/|mailto:)/i, ''))
    const isCaptiveAddress = link.matches('.qr-caption a, .qr-too-long a, a.link-url') ||
      (isWeb && link.getAttribute('aria-label') === href && link.getAttribute('title') === href && !text.startsWith('doi:'))
    if (isCaptiveAddress && link.closest('cite > .cite-text')) {
      link.replaceWith(bare)
    } else if (isAddressLabel && !isCaptiveAddress) {
      // An ordinary written address may gain a link, including in a citation.
      link.replaceWith(displayWebAddress(text))
    } else if (isCaptiveAddress) {
      link.textContent = bare
    } else if (isWeb && (text === href || displayWebAddress(text) === bare)) {
      link.textContent = bare
    }
  }
  for (const span of section.querySelectorAll('cite > span.cite-text')) {
    if (!span.childElementCount && span.attributes.length === 1 && span.className === 'cite-text') span.replaceWith(span.textContent)
  }
  for (const caption of section.querySelectorAll('figcaption.qr-caption')) {
    const label = caption.querySelector(':scope > a:only-child') ?? caption
    const raw = label.getAttribute('title')
    if (!raw || label.getAttribute('aria-label') !== raw) continue
    caption.setAttribute('title', raw)
    caption.setAttribute('aria-label', raw)
    caption.textContent = displayWebAddress(raw)
  }
  section.normalize()
  const nodes = section.ownerDocument.createTreeWalker(section, 4)
  while (nodes.nextNode()) {
    const node = nodes.currentNode
    if (node.parentElement.closest('a, code, pre, script, style, textarea')) continue
    // Title and statement word-tying stops at an anchor. Compare the written words independently
    // of that renderer-owned no-break separator.
    node.nodeValue = segmentInlineSource(node.nodeValue.replace(/\u00a0/g, ' ')).map(segment => segment.kind === 'url'
      ? displayWebAddress(segment.source) : segment.source).join('')
  }
  return { html: section.outerHTML, links, section }
}

const tagKind = name => ['a', 'b', 'cite', 'code', 'div', 'h1', 'h2', 'h3', 'p', 'span', 'svg', 'td', 'video'].includes(name) ? name : 'element'

function difference(a, b, parent = 'section') {
  if (!a || !b) return 'node count in ' + parent
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) return 'node kind in ' + parent
  if (a.nodeType === 3) {
    if (a.nodeValue === b.nodeValue) return null
    const shape = value => value.replace(/[^\p{L}\p{N}]/gu, '')
    const reason = shape(a.nodeValue) === shape(b.nodeValue) ? 'punctuation/spacing' : 'words'
    return reason + ' in ' + parent
  }
  if (a.nodeType !== 1) return null
  if (a.innerHTML === b.innerHTML && a.attributes.length === b.attributes.length &&
      [...a.attributes].every(attr => b.getAttribute(attr.name) === attr.value)) return null
  if (a.attributes.length !== b.attributes.length || [...a.attributes].some(attr => b.getAttribute(attr.name) !== attr.value)) return 'attributes on ' + tagKind(a.localName)
  a.normalize()
  b.normalize()
  for (let index = 0; index < Math.max(a.childNodes.length, b.childNodes.length); index++) {
    const result = difference(a.childNodes[index], b.childNodes[index], tagKind(a.localName))
    if (result) return result
  }
  return null
}

export function linkDisplayDifference(before, after, source = '') {
  const old = linkDisplaySignature(before)
  const next = linkDisplaySignature(after)
  for (const [href, count] of next.links) {
    if (count <= (old.links.get(href) ?? 0) || !/^(?:https?:\/\/|mailto:)/i.test(href)) continue
    if (source.includes(href) || before.includes(escapeHtml(href))) continue
    const written = href.replace(/^(?:https?:\/\/|mailto:)/i, '')
    const address = bareUrlAt(written, 0)
    if (address?.source !== written || address.url !== href) return 'unwritten destination'
  }
  if ([...old.links].some(([href, count]) => (next.links.get(href) ?? 0) < count)) {
    return old.html === next.html ? 'previous href absent' : 'previous href absent and ' + difference(old.section, next.section)
  }
  return old.html === next.html ? null : difference(old.section, next.section) ?? 'other markup'
}
