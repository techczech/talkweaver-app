import { type ReactNode } from 'react'
import { ChevronRight, Folder } from 'lucide-react'
import type { VaultView } from '../../../preload'
import { crumbParts } from '../../../shared/vault-gallery-browse'
import type { ExplorerPlace } from './vault-gallery/explorerModel'
import { VaultBadge } from './talklist/VaultRows'

export type EditorPlace = ExplorerPlace & { vault: VaultView }

export default function EditorLocation({ place, open, onReveal, children }: {
  place?: EditorPlace
  open: boolean
  onReveal?: (place?: ExplorerPlace) => void
  children: ReactNode
}) {
  return <nav className="editor-location" aria-label="Talk location">
    {place && onReveal && <button type="button" className="vx-button" aria-expanded={open} onClick={() => onReveal()}>
      <Folder size={15} aria-hidden />Vault
    </button>}
    {place && <>
      <ChevronRight size={13} aria-hidden />
      <button type="button" className="editor-location-folder editor-location-vault" aria-label={place.vault.name} title={place.vault.name} onClick={() => onReveal?.({ vaultId: place.vaultId, folder: '' })}>
        <VaultBadge vault={place.vault} size={16} /><span>{place.vault.name}</span>
      </button>
      {crumbParts(place.folder).map(({ label, path }) => <div className="editor-folder-crumb" key={path ?? 'gap'}>
        <ChevronRight size={13} aria-hidden />
        {path === null ? <span>{label}</span> : <button type="button" className="editor-location-folder" title={path}
          onClick={() => onReveal?.({ vaultId: place.vaultId, folder: path })}><span>{label}</span></button>}
      </div>)}
    </>}
    {place && onReveal && <ChevronRight size={13} aria-hidden />}
    <div className="editor-location-talk">{children}</div>
  </nav>
}
