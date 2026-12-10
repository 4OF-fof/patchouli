import type { IconRef } from '@patchouli/ui'
import { isNoteEntry } from '../../model/archive'
import { isFolderItem } from '../../model/folder'
import type { Item, Library } from '../../model/library'
import { ownIcon } from '../../plugins/icons'
import type { PageEnv } from '../../shell/page'

/** 素材を開いたタブのアイコン。受け持つプラグインのアイコンにし、フォルダの素材は種類ごとのアイコンにする。 */
export function assetIcon(it: Item | undefined, lib: Library, linkPlugin: PageEnv['linkPlugin']): IconRef {
  if (!it) return 'file'
  if (it.note || isNoteEntry(it)) return 'note'
  const f = lib.formats.get(it.ext)
  if (isFolderItem(it.ext)) return f?.icon ?? 'folder'
  if (!f) return 'unknownFile'
  if (f.link) {
    const p = it.url && linkPlugin(it.url)
    return p ? ownIcon(p) : 'globe'
  }
  return f.plugin ? ownIcon(f.plugin) : 'file'
}
