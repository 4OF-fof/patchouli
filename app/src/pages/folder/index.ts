import type { Json } from '../../../plugins/sdk'
import { extensionOf, folderScreen } from '../../model/folder'
import { isJson } from '../../plugins/json'
import { type Page, definePage, str } from '../../shell/page'
import { FolderPage } from './FolderPage'

export interface FolderView {
  s: 'folder'
  id: string
  /** プロジェクトの概要を書き換えている。作ったばかりのときに付ける */
  editing?: boolean
  /** 画面のある拡張フォルダで、中の素材の一覧を出す */
  list?: boolean
  /** プラグインがないときに開いている中のフォルダ。「/」区切り */
  path?: string
  /** プラグインがないときに大きく見ている画像 */
  file?: string
  /** openFolder の state で渡された値。 */
  state?: Json
}

const tail = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export const folderPage: Page<FolderView> = definePage({
  kind: 'folder',
  label: (v, { lib }) => {
    const at = v.file ?? v.path
    return at ? tail(at) : (lib().folderBy.get(v.id)?.name ?? 'フォルダ')
  },
  icon: (v, { lib, screens }) => {
    if (v.file) return 'file'
    if (v.path) return 'folder'
    const f = lib().folderBy.get(v.id)
    if (!f) return 'warning'
    if (f.type === null) return 'group'
    const ext = extensionOf(f)
    if (!ext || v.list) return 'project'
    return folderScreen(screens(), ext)?.icon ?? 'warning'
  },
  save: (v) => ({ ...v, editing: undefined }),
  restore: (x, { lib }) => {
    const id = str(x.id)
    if (!id || !lib().folderBy.has(id)) return undefined
    const [path, file] = [str(x.path), str(x.file)]
    const state = isJson(x.state) ? x.state : undefined
    return {
      s: 'folder',
      id,
      ...(x.list === true && { list: true }),
      ...(path && { path }),
      ...(file && { file }),
      ...(state !== undefined && { state }),
    }
  },
  component: FolderPage,
})
