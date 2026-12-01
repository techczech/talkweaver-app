// Bounded, content-addressed parts of a handout document. Split at section boundaries when possible;
// a single long section can span files. The browser restores the original document bytes and URL.
import { createHash } from 'node:crypto'
import { fetchHandoutPart } from '../../assets/runtime/handout-part-fetch.mjs'

export function chunkHandoutPage(html, { dir, maxBytes, download = false, hrefPrefix = '' }) {
  if (Buffer.byteLength(html) <= maxBytes) return { html, files: [] }
  const bytes = Buffer.from(html)
  const partBytes = Math.min(maxBytes, 8 * 1024 * 1024)
  const files = []
  let from = 0
  let measured = 0
  let offset = 0
  let section
  const add = (end) => {
    while (from < end) {
      const data = bytes.subarray(from, Math.min(from + partBytes, end))
      const hash = createHash('sha256').update(data).digest('hex').slice(0, 32)
      files.push({ path: `${dir}/${hash}.page.bin`, data })
      from += data.length
    }
  }
  for (const match of html.matchAll(/<section\b[^>]*\bdata-share-index="\d+"[^>]*>/g)) {
    const next = match[0].match(/\bdata-section="([^"]*)"/)?.[1] ?? ''
    if (section !== undefined && next !== section) {
      offset += Buffer.byteLength(html.slice(measured, match.index))
      measured = match.index
      add(offset)
    }
    section = next
  }
  add(bytes.length)

  // References carry no authored text or names. The same list is also used to retain the parts
  // of the previous publish, for a browser that is still using its old page.
  const head = html.slice(0, html.indexOf('</head>') < 0 ? 0 : html.indexOf('</head>'))
  const title = head.match(/<title>[^<]*<\/title>/i)?.[0] ?? (download ? '<title>Download slides</title>' : '<title>Open slides</title>')
  const metadata = [...head.matchAll(/<meta\s+(?:name="description"|property="og:[a-z_]+")\s+content="[^"]*"\s*\/?>/gi)].map(match => match[0]).join('')
  const refs = files.map(file => `<meta data-handout-chunk="${hrefPrefix}${file.path}">`).join('')
  const mediaRefs = [...new Set([...html.matchAll(/data-lazy-(?:src|poster)="((?:\.\.\/)?slide-assets\/[a-z0-9.]+)"/g)].map(match => match[1]))]
    .map(href => `<meta data-lazy-src="${href}">`).join('')
  return {
    files,
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${title}${metadata}${refs}${mediaRefs}
<style>body{font:1rem system-ui;max-width:34rem;margin:4rem auto;padding:0 1rem}button{font:inherit;padding:.6rem 1rem}</style>
</head><body><h1>${download ? 'Download slides' : 'Open slides'}</h1>
<p id="status" role="status">${download ? 'Save the complete handout as an HTML file you can open offline.' : 'Loading slides…'}</p>
<button id="load" type="button"${download ? '' : ' hidden'}>${download ? 'Save offline' : 'Retry'}</button>
<a id="save" hidden>Save offline</a>
<noscript>Enable JavaScript to open this handout.</noscript>
<script>
${fetchHandoutPart.toString()}
const button = document.getElementById('load');
const statusLine = document.getElementById('status');
const parts = Array.from(document.querySelectorAll('[data-handout-chunk]'), node => node.dataset.handoutChunk);
async function loadHandout() {
  button.disabled = true;
  statusLine.textContent = 'Loading slides…';
  try {
    const buffers = [];
    for (const part of parts) {
      buffers.push(...await fetchHandoutPart(window, part));
    }
    const file = new Blob(buffers, { type: 'text/html;charset=utf-8' });
    ${download ? `const save = document.getElementById('save');
    if (save.href) URL.revokeObjectURL(save.href);
    save.href = URL.createObjectURL(file);
    try { save.download = decodeURIComponent(location.pathname.split('/').pop()).replace(/-download(?:\\.html)?$/, '.html'); }
    catch { save.download = 'handout.html'; }
    save.hidden = false;
    button.hidden = true;
    statusLine.textContent = 'The offline handout is ready.';
    save.click();` : `const markup = await file.text();
    document.open();
    document.write(markup);
    document.close();`}
  } catch {
    statusLine.textContent = 'The slides could not be loaded. Check your connection and try again.';
    button.hidden = false;
    button.disabled = false;
  }
}
button.addEventListener('click', loadHandout);
${download ? '' : 'loadHandout();'}
</script></body></html>`,
  }
}
