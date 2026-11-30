import { useEdits, useLibrary } from '../../app/services'
import { extensionOf } from '../../model/folder'
import { useOverlay } from '../../shell/overlay'

/** プロジェクトか拡張フォルダを削除する前に確かめる。 */
export function useRemoveFolder() {
  const { lib } = useLibrary()
  const edits = useEdits()
  const overlay = useOverlay()
  return async (id: string) => {
    const f = lib().folderBy.get(id)
    if (!f) return
    const ok = await overlay.confirm({
      title: `「${f.name}」を削除しますか？`,
      description: extensionOf(f)
        ? 'フォルダと中のファイルをごみ箱に移動します。'
        : `中の項目（${lib().inFolder(id).length} 件）とフォルダはフォルダなしに移動し、概要はごみ箱に移動します。`,
      confirmLabel: '削除',
      danger: true,
    })
    if (ok) edits.deleteFolder(id)
  }
}
