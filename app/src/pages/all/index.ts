import { type Page, definePage } from '../../shell/page'
import { AllPage } from './AllPage'

export interface AllView {
  s: 'all'
}

export const allPage: Page<AllView> = definePage({
  kind: 'all',
  label: () => 'すべて',
  icon: () => 'grid',
  restore: () => ({ s: 'all' }),
  component: AllPage,
})
