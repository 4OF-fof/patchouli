import { type Page, definePage } from '../../shell/page'
import { TrashPage } from './TrashPage'

export interface TrashView {
  s: 'trash'
}

export const trashPage: Page<TrashView> = definePage({
  kind: 'trash',
  label: () => '削除済み',
  icon: () => 'trash',
  save: () => ({ s: 'trash' }),
  restore: () => ({ s: 'trash' }),
  component: TrashPage,
})
