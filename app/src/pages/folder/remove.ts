import { useEdits, useLibrary } from '../../app/services'
import { useOverlay } from '../../shell/overlay'

/** 拡張フォルダを削除する前に確かめる。 */
export function useRemoveFolder() {
  const { lib } = useLibrary()
  const edits = useEdits()
  const overlay = useOverlay()
  return async (id: string) => {
    const f = lib().folderBy.get(id)
    if (!f) return
    const ok = await overlay.confirm({
      title: `「${f.name}」を削除しますか？`,
      description: `中の項目（${lib().inFolder(id).length} 件）とフォルダを${lib().placeName({ folder: f.parent }) ?? 'フォルダなし'}に移動し、フォルダをごみ箱に移動します。`,
      confirmLabel: '削除',
      danger: true,
    })
    if (ok) edits.deleteFolder(id)
  }
}
