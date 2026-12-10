import type { Json } from '../../../plugins/sdk'
import { extensionOf, folderKind } from '../../model/folder'
import { isJson } from '../../plugins/json'
import { type Page, definePage, str } from '../../shell/page'
import { FolderPage } from './FolderPage'

export interface FolderView {
  s: 'folder'
  id: string
  /** 画面のある拡張フォルダで、中の素材の一覧を出す */
  list?: boolean
  /** openFolder の state で渡された値。 */
  state?: Json
}

export const folderPage: Page<FolderView> = definePage({
  kind: 'folder',
  label: (v, { lib }) => lib().folderBy.get(v.id)?.name ?? 'フォルダ',
  icon: (v, { lib }) => {
    const f = lib().folderBy.get(v.id)
    if (!f) return 'warning'
    if (f.type === null) return 'group'
    const ext = extensionOf(f)
    if (!ext || v.list) return 'project'
    return folderKind(lib().formats, ext)?.icon ?? 'warning'
  },
  restore: (x, { lib }) => {
    const id = str(x.id)
    if (!id || !lib().folderBy.has(id)) return undefined
    const state = isJson(x.state) ? x.state : undefined
    return {
      s: 'folder',
      id,
      ...(x.list === true && { list: true }),
      ...(state !== undefined && { state }),
    }
  },
  keep: (v, { lib }) => (lib().folderBy.has(v.id) ? v : undefined),
  component: FolderPage,
})
