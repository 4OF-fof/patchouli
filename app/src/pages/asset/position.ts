import type { Library } from '../../model/library'
import { viewState } from '../../shell/page'
import type { EntryView } from '../entry'
import type { AssetView } from '.'

/** 素材の画面で出している素材の ID。前後の並びが変わっても同じ素材を指す */
export const assetIdOf = viewState<AssetView, string>((v) => v.list[v.index] ?? '')

export const assetId = (v: AssetView) => assetIdOf(v)[0]()

/** 素材の画面の前後の並び。画面を出しているあいだ、ライブラリの変化に合わせて画面が書き換える */
export const assetListOf = viewState<AssetView, string[]>((v) => v.list)

/** 今のライブラリでの前後の並び。live がなければ、開いたときの並びから消えたものを除く */
export const listNow = (v: AssetView, lib: Library) => v.live?.() ?? v.list.filter((id) => lib.byId.has(id))

/** 並び ids に、出している素材 id を残す。条件から外れても見ているあいだは残し、前の並び prev で直前にあった素材のうしろに置く */
export function keepShown(ids: string[], prev: string[], id: string) {
  if (ids.includes(id)) return ids
  const has = new Set(ids)
  const before = prev.slice(0, Math.max(0, prev.indexOf(id))).findLast((x) => has.has(x))
  return ids.toSpliced(before === undefined ? 0 : ids.indexOf(before) + 1, 0, id)
}

/** アーカイブの中のファイルの画面で動いた位置 */
export const entryIndexOf = viewState<EntryView, number>((v) => v.index)

export const entryIndex = (v: EntryView) => entryIndexOf(v)[0]()
