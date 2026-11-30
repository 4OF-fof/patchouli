import { type Page, definePage } from '../../shell/page'
import { CollectionsPage } from './CollectionsPage'

export interface CollectionsView {
  s: 'clist'
}

export const collectionsPage: Page<CollectionsView> = definePage({
  kind: 'clist',
  label: () => 'フォルダ',
  icon: () => 'collection',
  restore: () => ({ s: 'clist' }),
  component: CollectionsPage,
})
