import { Readable } from 'node:stream'
import { createGunzip } from 'node:zlib'
import type { EncodedEditorDeck } from '../shared/slide-preview'

// Keep Electron's protocol transport from holding an encoded copy of a whole deck.
export function* htmlChunks(html: string): Generator<string> {
  for (let offset = 0; offset < html.length;) {
    let end = Math.min(html.length, offset + 128 * 1024)
    const last = html.charCodeAt(end - 1)
    if (end < html.length && last >= 0xd800 && last <= 0xdbff) end -= 1
    yield html.slice(offset, end)
    offset = end
  }
}

export function htmlResponse(document: string | EncodedEditorDeck): Response {
  const body = typeof document === 'string' ? streamHtml(document)
    : Readable.toWeb(Readable.from([document.gzip]).pipe(createGunzip({ chunkSize: 128 * 1024 })), {
        strategy: { highWaterMark: 256 * 1024, size: (chunk: Uint8Array) => chunk.byteLength }
      }) as ReadableStream<Uint8Array<ArrayBuffer>>
  return new Response(body, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
  })
}

function streamHtml(html: string): ReadableStream<Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder()
  const chunks = htmlChunks(html)
  return new ReadableStream({
    pull(controller) {
      const chunk = chunks.next()
      if (chunk.done) controller.close()
      else controller.enqueue(encoder.encode(chunk.value))
    },
    cancel() { chunks.return(undefined) }
  })
}
