import { type Page, definePage } from '../../shell/page'
import { LegacyPage } from '../legacy'

export interface TagsView {
  s: 'tlist'
}

export const tagsPage: Page<TagsView> = definePage({
  kind: 'tlist',
  label: () => 'タグ一覧',
  icon: () => 'hash',
  restore: () => ({ s: 'tlist' }),
  component: LegacyPage,
})
