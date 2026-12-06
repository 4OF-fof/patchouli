import { type DropTarget, startCarry } from '@patchouli/frame'
import { useEdits, useLibrary } from '../app/services'
import type { View } from '../app/view'
import { type Place, ROOT, samePlace } from '../model/library'

/** 運んでいる項目。 */
class CarriedItems {
  readonly ids: string[]
  constructor(ids: string[]) {
    this.ids = ids
  }
}

/** つかんだカードから項目を運ぶ。pointerdown から呼ぶ。face はカーソルに付ける写しの元 */
export const carryItems = (e: PointerEvent, ids: string[], face: Element, onStart?: () => void) =>
  startCarry(e, { data: new CarriedItems(ids), face, count: ids.length, onStart })

/** 項目を落とすと移す場所。フォルダの画面はそのフォルダ、すべての画面はフォルダなし */
export const placeOfView = (v: View): Place | undefined =>
  v.s === 'folder' ? { folder: v.id } : v.s === 'all' ? ROOT : undefined

/** 運んだ項目を place へ移す落とす先を作る。open を渡すと、上で待ったときに呼ぶ */
export function usePlaceDrop() {
  const { lib } = useLibrary()
  const { moveItems } = useEdits()
  return (place: Place, open?: () => void): DropTarget => ({
    accepts: (d) =>
      d instanceof CarriedItems &&
      d.ids.some((id) => {
        const it = lib().byId.get(id)
        return !!it && !samePlace(it, place)
      }),
    drop: (d) => {
      if (d instanceof CarriedItems) moveItems(d.ids, place, { undo: true })
    },
    hold: open && (() => open()),
  })
}
