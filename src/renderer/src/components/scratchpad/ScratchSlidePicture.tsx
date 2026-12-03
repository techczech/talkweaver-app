import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { frontmatterEndIndex } from '../../../../shared/heading-lines'
import { withoutSlideIds } from '../../../../shared/sketch-proposals'

type PictureRequest = (markdown: string) => Promise<string | null>
export const ScratchSlidePictures = createContext<PictureRequest | null>(null)

export function scratchPictureSource(outline: string, markdown: string): string {
  const lines = outline.replace(/\r\n?/g, '\n').split('\n')
  const frontmatter = lines.slice(0, frontmatterEndIndex(lines) + 1)
  const [heading, ...body] = withoutSlideIds(markdown.split('\n'))
  return [...frontmatter, '', `${heading} {id=spv01}`, ...body].join('\n')
}

export function ScratchSlidePicture({ markdown, cls }: { markdown: string; cls: string }): JSX.Element {
  const render = useContext(ScratchSlidePictures)
  const node = useRef<HTMLDivElement>(null)
  const [image, setImage] = useState<{ markdown: string; render: PictureRequest; url: string | null } | null>(null)
  useEffect(() => {
    if (!render || !node.current) return
    let live = true
    const observe = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observe.disconnect()
      void render(markdown).then(url => {
        if (live) setImage({ markdown, render, url })
      }, () => { if (live) setImage({ markdown, render, url: null }) })
    }, { rootMargin: '100px' })
    observe.observe(node.current)
    return () => { live = false; observe.disconnect() }
  }, [markdown, render])
  const current = image?.markdown === markdown && image.render === render ? image : null
  return <div ref={node} className={cls}>
    {current?.url
      ? <img src={current.url} alt="" draggable={false} onError={() => setImage({ ...current, url: null })} />
      : <span className="sp-picture-status">{current ? 'Preview unavailable' : 'Rendering slide…'}</span>}
  </div>
}
