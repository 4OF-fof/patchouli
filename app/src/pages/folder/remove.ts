import { useEdits, useLibrary } from '../../app/services'
import { useOverlay } from '../../shell/overlay'

/** フォルダを削除する前に確かめる。 */
export function useRemoveFolder() {
  const { lib } = useLibrary()
  const edits = useEdits()
  const overlay = useOverlay()
  return async (id: string) => {
    const f = lib().folderBy.get(id)
    const del = edits.deleteFolder
    if (!f || !del) return
    const ok = await overlay.confirm({
      title: `「${f.name}」を削除しますか？`,
      description: '中の項目は削除されません。',
      confirmLabel: '削除',
      danger: true,
    })
    if (ok) del(id)
  }
}
