import { useState, type ComponentProps, type ReactNode } from 'react'
import { liveShortcutLabel } from '../keymap/store'
import { surfaceKey } from '../keymap/surfaceKeys'
import ImageDrawer from './ImageDrawer'
import type { DrawerTab } from './imageDrawerModel'
import PlainIconPicker from './PlainIconPicker'

const MODES = [
  { id: 'images', label: 'Images', shortcut: 'app.image-search' },
  { id: 'slides', label: 'Slides', shortcut: 'app.find' },
  { id: 'icons', label: 'Icons', shortcut: 'app.find-icons' }
] as const

export type FindMode = typeof MODES[number]['id']

export default function FindPanel({ mode, onMode, onClose, images, slides, onPickIcon }: {
  mode: FindMode
  onMode: (mode: FindMode) => void
  onClose: () => void
  images: Omit<ComponentProps<typeof ImageDrawer>, 'onClose' | 'search'>
  slides: ReactNode
  onPickIcon: (key: string) => void
}) {
  const [imageQuery, setImageQuery] = useState('')
  const [imageTab, setImageTab] = useState<DrawerTab>('images')
  const [iconQuery, setIconQuery] = useState('')
  const shortcut = liveShortcutLabel(MODES.find(item => item.id === mode)!.shortcut)
  return (
    <aside className="find-panel" aria-label="Find" data-find-panel={mode} onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing) return
      const close = mode === 'slides' ? surfaceKey(event.nativeEvent, 'talk-search-close')
        : event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
      if (!close) return
      event.stopPropagation()
      event.preventDefault()
      onClose()
    }}>
      <div className="find-panel__head">
        <b>Find</b>
        {shortcut !== 'no shortcut' && <kbd>{shortcut}</kbd>}
      </div>
      <div className="find-panel__modes" role="group" aria-label="Find mode">
        {MODES.map(item => (
          <button key={item.id} type="button" aria-pressed={mode === item.id} onClick={() => onMode(item.id)}>{item.label}</button>
        ))}
      </div>
      {mode === 'images' && <ImageDrawer {...images} onClose={onClose}
        search={{ query: imageQuery, tab: imageTab, onQueryChange: setImageQuery, onTabChange: setImageTab }} />}
      {mode === 'slides' && slides}
      {mode === 'icons' && <PlainIconPicker current={null} onPick={onPickIcon} onClose={onClose}
        search={{ query: iconQuery, onQueryChange: setIconQuery }} />}
    </aside>
  )
}
