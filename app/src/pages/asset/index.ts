import { sorter } from '../../model/filter'
import { type Item, type Library, samePlace } from '../../model/library'
import { prefs } from '../../model/prefs'
import { type Page, definePage, str } from '../../shell/page'
import type { View } from '..'
import { AssetPage } from './AssetPage'
import { assetIcon } from './icon'
import { assetIndex } from './position'

export interface AssetView {
  s: 'asset'
  list: string[]
  index: number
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
  const ids = items
    .filter((x) => !x.note)
    .toSorted(sorter(prefs().sort, (x) => lib.formats.get(x.ext)?.name ?? x.ext))
    .map((x) => x.id)
  return ids.includes(it.id) ? ids : [it.id]
}

export const assetPage: Page<AssetView> = definePage({
  kind: 'asset',
  label: (v, { lib }) => lib().byId.get(v.list[assetIndex(v)] ?? '')?.name ?? '素材',
  icon: (v, { lib, linkPlugin }) => assetIcon(lib().byId.get(v.list[assetIndex(v)] ?? ''), lib(), linkPlugin),
  // 前後の並びは数千件になることがあるので書かず、開き直すときに来た画面から作り直す
  save: (v) => ({ s: 'asset', id: v.list[assetIndex(v)] }),
  restore: (x, { lib, from }) => {
    const it = lib().byId.get(str(x.id) ?? '')
    if (!it || it.note) return undefined
    const list = assetList(lib(), from, it)
    return { s: 'asset', list, index: list.indexOf(it.id) }
  },
  // 出している素材が消えたら、同じ位置に来る素材を出す
  keep: (v, { lib }) => {
    const has = (id: string) => lib().byId.has(id)
    const list = v.list.filter(has)
    if (list.length === v.list.length) return v
    if (!list.length) return undefined
    const before = v.list.slice(0, assetIndex(v)).filter(has).length
    return { ...v, list, index: Math.min(before, list.length - 1) }
  },
  component: AssetPage,
})
