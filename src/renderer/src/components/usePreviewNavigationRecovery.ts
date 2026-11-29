import { useCallback, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { previewDocumentOf } from './fixedDeckPreviewModel'

const PREVIEW_COMMIT_TIMEOUT_MS = 6_000
type Recovery = { attempt: number; status: 'loading' | 'retrying' | 'recovered' | 'failed' }

/** Keep the first navigation in place until Chromium can apply later fragments in the same document. */
export function usePreviewNavigationRecovery(visibleUrl: string | undefined, requestedUrl: string | undefined) {
  const visible = previewDocumentOf(visibleUrl)
  const requested = previewDocumentOf(requestedUrl)
  const committed = useRef(new Set<string>())
  const provisional = useRef(new Map<string, string>())
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const [recoveries, setRecoveries] = useState<ReadonlyMap<string, Recovery>>(() => new Map())
  const [, applyFragment] = useReducer((version: number) => version + 1, 0)
  const status = requested ? recoveries.get(requested)?.status : undefined

  useLayoutEffect(() => {
    for (const url of [visibleUrl, requestedUrl]) {
      const document = previewDocumentOf(url)
      if (url && document && !committed.current.has(document) && !provisional.current.has(document)) {
        provisional.current.set(document, url)
      }
    }
  }, [visibleUrl, requestedUrl, status])

  useLayoutEffect(() => {
    for (const document of committed.current) {
      if (document !== visible && document !== requested) committed.current.delete(document)
    }
    for (const document of provisional.current.keys()) {
      if (document !== visible && document !== requested) provisional.current.delete(document)
    }
    setRecoveries(previous => {
      if ([...previous.keys()].every(document => document === visible || document === requested)) return previous
      return new Map([...previous].filter(([document]) => document === visible || document === requested))
    })
    if (!requested || committed.current.has(requested) || status === 'failed') return
    timer.current = setTimeout(() => {
      if (committed.current.has(requested)) return
      if (status !== 'retrying') provisional.current.delete(requested)
      setRecoveries(previous => {
        if (committed.current.has(requested)) return previous
        const attempt = previous.get(requested)?.attempt ?? 0
        return new Map(previous).set(requested, status === 'retrying'
          ? { attempt, status: 'failed' }
          : { attempt: attempt + 1, status: 'retrying' })
      })
    }, PREVIEW_COMMIT_TIMEOUT_MS)
    return () => clearTimeout(timer.current)
  }, [visible, requested, status])

  const acknowledge = useCallback((document: string) => {
    if (document !== visible && document !== requested) return
    committed.current.add(document)
    const original = provisional.current.get(document)
    provisional.current.delete(document)
    if (document === requested) clearTimeout(timer.current)
    if (original && original !== (document === requested ? requestedUrl : visibleUrl)) applyFragment()
    setRecoveries(previous => {
      const recovery = previous.get(document)
      if (!recovery || recovery.status === 'recovered') return previous
      return new Map(previous).set(document, { ...recovery, status: 'recovered' })
    })
  }, [visible, requested, visibleUrl, requestedUrl])

  function sourceFor(url: string | undefined): string | undefined {
    const document = previewDocumentOf(url)
    return document ? provisional.current.get(document) ?? url : url
  }
  function retry(): void {
    if (!requested) return
    provisional.current.delete(requested)
    setRecoveries(previous => {
      const recovery = previous.get(requested)
      if (recovery?.status !== 'failed') return previous
      return new Map(previous).set(requested, { attempt: recovery.attempt + 1, status: 'loading' })
    })
  }
  return { recoveries, status, acknowledge, sourceFor, retry }
}
