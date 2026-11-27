import { useEdits, useLibrary } from '../../app/services'
import { useOverlay } from '../../shell/overlay'

/** プロジェクトを削除する前に確かめる。 */
export function useRemoveProject() {
  const { lib } = useLibrary()
  const edits = useEdits()
  const overlay = useOverlay()
  return async (name: string) => {
    const ok = await overlay.confirm({
      title: `プロジェクト「${name}」を削除しますか？`,
      description: `中の項目（${lib().inProject(name).length} 件）とフォルダは所属なしに移動し、概要はごみ箱に移動します。`,
      confirmLabel: '削除',
      danger: true,
    })
    if (ok) edits.deleteProject(name)
  }
}
