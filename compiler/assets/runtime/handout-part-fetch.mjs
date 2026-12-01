// Embedded in the handout and its download page. Reset the deadline as bytes arrive, including
// on browsers without AbortSignal.timeout. A caller can cancel an off-screen media load.
export async function fetchHandoutPart(win, url, cancel, timeoutMs = 60000) {
  const controller = new win.AbortController()
  const abort = () => controller.abort()
  if (cancel?.aborted) abort()
  cancel?.addEventListener('abort', abort, { once: true })
  let timer
  const activity = () => {
    win.clearTimeout(timer)
    timer = win.setTimeout(abort, timeoutMs)
  }
  activity()
  try {
    const response = await win.fetch(url, { signal: controller.signal })
    if (!response.ok) throw new Error('A handout file could not be loaded')
    const reader = response.body?.getReader()
    if (!reader) return [await response.arrayBuffer()]
    const chunks = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return chunks
      chunks.push(value)
      activity()
    }
  } finally {
    win.clearTimeout(timer)
    cancel?.removeEventListener('abort', abort)
  }
}
