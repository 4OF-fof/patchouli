import { outerItem } from '../../model/archive'
import { type Page, definePage, str } from '../../shell/page'
import { ArchivePage } from './ArchivePage'

export interface ArchiveView {
  s: 'archive'
  id: string
  name: string
  path: string
}

export const archivePage: Page<ArchiveView> = definePage({
  kind: 'archive',
  label: (v) => v.path.slice(v.path.lastIndexOf('/') + 1) || v.name,
  icon: () => 'box',
  restore: (x, { lib }) => {
    const it = lib().byId.get(str(x.id) ?? '')
    return it ? { s: 'archive', id: it.id, name: it.name, path: str(x.path) ?? '' } : undefined
  },
  keep: (v, { lib }) => (lib().byId.has(outerItem(v.id)) ? v : undefined),
  component: ArchivePage,
})
