import type { IconRef } from '@patchouli/ui'
import { isNoteEntry } from '../../model/archive'
import { isFolderItem } from '../../model/folder'
import type { Item, Library } from '../../model/library'

/** 素材を開いたタブのアイコン。形式に合わせ、フォルダの素材は種類ごとのアイコンにする。 */
export function assetIcon(it: Item | undefined, lib: Library): IconRef {
  if (!it) return 'file'
  if (it.note || isNoteEntry(it)) return 'note'
  const f = lib.formats.get(it.ext)
  if (isFolderItem(it.ext)) return f?.icon ?? 'folder'
  if (!f) return 'unknownFile'
  if (f.link) return 'globe'
  if (f.archive) return 'fileArchive'
  return it.media ?? 'file'
}
