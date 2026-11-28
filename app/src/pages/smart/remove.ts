import { useEdits, useLibrary } from '../../app/services'
import { useOverlay } from '../../shell/overlay'

/** スマートフォルダを削除する前に確かめる。 */
export function useRemoveSmartFolder() {
  const { smartFolders } = useLibrary()
  const edits = useEdits()
  const overlay = useOverlay()
  return async (id: string) => {
    const f = smartFolders().find((x) => x.id === id)
    if (!f) return
    const ok = await overlay.confirm({
      title: `スマートフォルダ「${f.name}」を削除しますか？`,
      description: '保存した条件のみを削除します。項目は削除されません。',
      confirmLabel: '削除',
      danger: true,
    })
    if (ok) edits.deleteSmartFolder(id)
  }
}
