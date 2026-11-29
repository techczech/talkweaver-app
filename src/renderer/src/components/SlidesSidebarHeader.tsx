import type { SlidesPanelView } from '../../../shared/workspace-view'

export default function SlidesSidebarHeader({ view, onChange }: {
  view: SlidesPanelView
  onChange: (view: SlidesPanelView) => void
}) {
  return <div className="sidebar-modebar">
    <strong className="workspace-sidebar-heading">Slides</strong>
    <div className="tw-slides-switch" role="group" aria-label="Show slides as">
      <button type="button" aria-pressed={view === 'previews'} aria-label="Show slides as previews" title="Show slides as previews"
        onClick={() => onChange('previews')}>Previews</button>
      <button type="button" aria-pressed={view === 'outline'} aria-label="Show slides as an outline" title="Show slides as an outline"
        onClick={() => onChange('outline')}>Outline</button>
    </div>
  </div>
}
