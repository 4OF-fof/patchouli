import { type Page, definePage, str } from '../../shell/page'
import { LegacyPage } from '../legacy'

export interface GroupView {
  s: 'group'
  id: string
}

export const groupPage: Page<GroupView> = definePage({
  kind: 'group',
  label: (v, { lib }) => lib().groupBy.get(v.id)?.name ?? 'グループ',
  icon: () => 'group',
  restore: (x, { lib }) => {
    const id = str(x.id)
    return id && lib().groupBy.has(id) ? { s: 'group', id } : undefined
  },
  component: LegacyPage,
})
