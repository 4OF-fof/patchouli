import type { Json } from '../../../plugins/sdk'
import { folderScreen } from '../../model/folder'
import { isJson } from '../../plugins/json'
import { type Page, definePage, str } from '../../shell/page'
import { FolderPage } from './FolderPage'

export interface FolderView {
  s: 'folder'
  id: string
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
  label: (v, { folders }) => {
    const at = v.file ?? v.path
    return at ? tail(at) : (folders().find((f) => f.id === v.id)?.name ?? 'コレクション')
  },
  icon: (v, { folders, screens }) => {
    if (v.file) return 'file'
    if (v.path) return 'folder'
    const f = folders().find((x) => x.id === v.id)
    return (f && folderScreen(screens(), f.type)?.icon) ?? 'warning'
  },
  restore: (x, { folders }) => {
    const id = str(x.id)
    if (!id || !folders().some((f) => f.id === id)) return undefined
    const [path, file] = [str(x.path), str(x.file)]
    const state = isJson(x.state) ? x.state : undefined
    return { s: 'folder', id, ...(path && { path }), ...(file && { file }), ...(state !== undefined && { state }) }
  },
  component: FolderPage,
})
