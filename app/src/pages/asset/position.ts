import { viewState } from '../../shell/page'
import type { EntryView } from '../entry'
import type { AssetView } from '.'

/** 素材の画面で動いた位置。 */
export const assetIndexOf = viewState<AssetView | EntryView, number>((v) => v.index)

export const assetIndex = (v: AssetView | EntryView) => assetIndexOf(v)[0]()
