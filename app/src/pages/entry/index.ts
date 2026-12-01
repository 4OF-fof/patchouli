import type { EntryItem } from '../../model/archive'
import { type Page, definePage } from '../../shell/page'
import { assetIndex } from '../asset/position'
import { AssetPage } from '../asset/AssetPage'
import { assetIcon } from '../asset/icon'

export interface EntryView {
  s: 'entry'
  items: EntryItem[]
  index: number
}

export const entryPage: Page<EntryView> = definePage({
  kind: 'entry',
  label: (v) => v.items[assetIndex(v)]?.name ?? '素材',
  icon: (v, { lib, linkPlugin }) => assetIcon(v.items[assetIndex(v)], lib(), linkPlugin),
  save: () => ({ s: 'entry' }),
  restore: () => undefined,
  component: AssetPage,
})
