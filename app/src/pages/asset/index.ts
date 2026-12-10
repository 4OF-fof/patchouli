import { untrack } from 'solid-js'
import { sorter } from '../../model/filter'
import { type Item, type Library, samePlace } from '../../model/library'
import { prefs } from '../../model/prefs'
import { type Page, definePage, str } from '../../shell/page'
import type { View } from '..'
import { AssetPage } from './AssetPage'
import { assetIcon } from './icon'
import { assetId, assetListOf, listNow } from './position'

export interface AssetView {
  s: 'asset'
  /** 開いたときの前後の並び */
  list: string[]
  index: number
  /** 前後の並びを今のライブラリで作り直す。開いた一覧の条件を閉じ込める。なければ list から消えたものを除くだけ */
  live?: () => string[]
  at?: number
  /** false なら右の情報欄と、その表示の切り替えを出さない */
  info?: false
}

/** 開き直した素材の前後に並べるもの。来た画面の項目を、既定の順に並べる。 */
function assetList(lib: Library, from: View | undefined, it: Item) {
  const items =
    from?.s === 'all'
      ? lib.items
      : from?.s === 'folder'
        ? lib.inFolder(from.id)
        : from?.s === 'tag'
          ? (lib.tagGroups().get(from.tag) ?? [])
          : lib.items.filter((x) => samePlace(x, it))
  return items
    .filter((x) => !x.note)
    .toSorted(sorter(prefs().sort, (x) => lib.formats.get(x.ext)?.name ?? x.ext))
    .map((x) => x.id)
}

export const assetPage: Page<AssetView> = definePage({
  kind: 'asset',
  label: (v, { lib }) => lib().byId.get(assetId(v))?.name ?? '素材',
  icon: (v, { lib, linkPlugin }) => assetIcon(lib().byId.get(assetId(v)), lib(), linkPlugin),
  // 前後の並びは数千件になることがあるので書かず、開き直すときに来た画面から作り直す
  save: (v) => ({ s: 'asset', id: assetId(v) }),
  restore: (x, { lib, from }) => {
    const it = lib().byId.get(str(x.id) ?? '')
    if (!it || it.note) return undefined
    const live = () => assetList(lib(), from, it)
    const list = live()
    return list.includes(it.id)
      ? { s: 'asset', list, index: list.indexOf(it.id), live }
      : { s: 'asset', list: [it.id], index: 0 }
  },
  // 出している素材が消えたら、前の並びでそのうしろにあった素材を出す。前後の並びの変化は画面が合わせる
  keep: (v, { lib }) => {
    const id = untrack(() => assetId(v))
    if (lib().byId.has(id)) return v
    const list = listNow(v, lib())
    if (!list.length) return undefined
    const has = new Set(list)
    const prev = untrack(() => assetListOf(v)[0]())
    const at = prev.indexOf(id)
    const next = [...prev.slice(at + 1), ...prev.slice(0, Math.max(0, at)).toReversed()].find((x) => has.has(x))
    return { ...v, list, index: next === undefined ? 0 : list.indexOf(next), at: undefined }
  },
  component: AssetPage,
})
