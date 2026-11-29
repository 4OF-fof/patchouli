import { useEdits, useLibrary } from '../../app/services'
import { useOverlay } from '../../shell/overlay'

/** プロジェクトを削除する前に確かめる。 */
export function useRemoveProject() {
  const { lib } = useLibrary()
  const edits = useEdits()
  const overlay = useOverlay()
  return async (id: string) => {
    const p = lib().projectBy.get(id)
    if (!p) return
    const ok = await overlay.confirm({
      title: `プロジェクト「${p.name}」を削除しますか？`,
      description: `中の項目（${lib().inProject(id).length} 件）とフォルダは所属なしに移動し、概要はごみ箱に移動します。`,
      confirmLabel: '削除',
      danger: true,
    })
    if (ok) edits.deleteProject(id)
  }
}
