import { useEdits } from '../../app/services'
import type { Folder } from '../../model/folder'
import { useOverlay } from '../../shell/overlay'

/** 拡張フォルダを削除する前に確かめる。 */
export function useRemoveFolder() {
  const edits = useEdits()
  const overlay = useOverlay()
  return async (f: Pick<Folder, 'id' | 'name'>) => {
    const ok = await overlay.confirm({
      title: `「${f.name}」を削除しますか？`,
      description: 'フォルダと中のファイルをごみ箱に移動します。',
      confirmLabel: '削除',
      danger: true,
    })
    if (ok) edits.deleteFolder(f.id)
  }
}
