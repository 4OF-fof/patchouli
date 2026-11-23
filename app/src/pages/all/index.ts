import { type Page, definePage } from '../../shell/page'
import { LegacyPage } from '../legacy'

export interface AllView {
  s: 'all'
}

export const allPage: Page<AllView> = definePage({
  kind: 'all',
  label: () => 'すべて',
  icon: () => 'grid',
  restore: () => ({ s: 'all' }),
  component: LegacyPage,
})
