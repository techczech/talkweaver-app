import { SPLIT_TALK_TITLE_LABEL, splitTalkTitle } from '../../../shared/title-subtitle'

export function SplitTalkTitleButton({ title, subtitle = '', onSplit, disabled }: {
  title: string
  subtitle?: string
  onSplit: (title: string, subtitle: string) => void
  disabled?: boolean
}) {
  const split = splitTalkTitle(title)
  if (!split) return null
  return <div>
    <button type="button" className="toolbar-btn" disabled={disabled} onClick={() => onSplit(split.title, split.subtitle)}>
      {SPLIT_TALK_TITLE_LABEL}
    </button>
    {subtitle && subtitle !== split.subtitle && <small> Replaces the subtitle with “{split.subtitle}”.</small>}
  </div>
}
