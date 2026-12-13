import { folderKind } from '../../model/folder'
import { type Page, definePage, str } from '../../shell/page'
import { FolderPage } from './FolderPage'

export interface FolderView {
  s: 'folder'
  id: string
}

export const folderPage: Page<FolderView> = definePage({
  kind: 'folder',
  label: (v, { lib }) => lib().folderBy.get(v.id)?.name ?? 'フォルダ',
  icon: (v, { lib }) => {
    const f = lib().folderBy.get(v.id)
    if (!f) return 'warning'
    if (f.type === null) return 'group'
    return folderKind(lib().formats, f.type)?.icon ?? 'project'
  },
  restore: (x, { lib }) => {
    const id = str(x.id)
    return id && lib().folderBy.has(id) ? { s: 'folder', id } : undefined
  },
  keep: (v, { lib }) => (lib().folderBy.has(v.id) ? v : undefined),
  component: FolderPage,
})
