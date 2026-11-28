import { sorter } from '../../model/filter'
import { type Item, type Library, samePlace } from '../../model/library'
import { prefs } from '../../model/prefs'
import { type Page, definePage, str } from '../../shell/page'
import type { View } from '..'
import { AssetPage } from './AssetPage'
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
      : from?.s === 'project'
        ? lib.inProject(from.name)
        : from?.s === 'group'
          ? lib.inGroup(from.id)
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
  icon: () => 'file',
  // 前後の並びは数千件になることがあるので書かず、開き直すときに来た画面から作り直す
  save: (v) => ({ s: 'asset', id: v.list[assetIndex(v)] }),
  restore: (x, { lib, from }) => {
    const it = lib().byId.get(str(x.id) ?? '')
    if (it) {
      if (it.note) return undefined
      const list = assetList(lib(), from, it)
      return { s: 'asset', list, index: list.indexOf(it.id) }
    }
    const list = (Array.isArray(x.list) ? x.list : []).filter(
      (id): id is string => typeof id === 'string' && lib().byId.get(id)?.note === false,
    )
    const index = typeof x.index === 'number' ? x.index : 0
    return list.length ? { s: 'asset', list, index: Math.min(Math.max(0, index), list.length - 1) } : undefined
  },
  component: AssetPage,
})
