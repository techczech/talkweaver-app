import { Clock, Folder } from 'lucide-react'

export type ExplorerSidebarView = 'Folders' | 'Recent'

export default function ExplorerSidebarMode({ view, onChange }: {
  view: ExplorerSidebarView
  onChange: (view: ExplorerSidebarView) => void
}) {
  return <div className="vx-seg" role="group" aria-label="Sidebar view">
    {([['Folders', Folder], ['Recent', Clock]] as const).map(([value, Glyph]) =>
      <button key={value} type="button" aria-pressed={view === value} onClick={() => onChange(value)}>
        <Glyph size={14} aria-hidden />{value}
      </button>
    )}
  </div>
}
