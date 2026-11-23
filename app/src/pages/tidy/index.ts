import { type Page, definePage } from '../../shell/page'
import { LegacyPage } from '../legacy'

export interface TidyView {
  s: 'tidy'
  id?: string
}

export const tidyPage: Page<TidyView> = definePage({
  kind: 'tidy',
  label: () => '分類の確認',
  icon: () => 'tag',
  save: () => ({ s: 'tidy' }),
  restore: () => ({ s: 'tidy' }),
  component: LegacyPage,
})
