import { type Page, definePage } from '../../shell/page'
import { TidyPage } from './TidyPage'

export interface TidyView {
  s: 'tidy'
  /** 最初に展開する項目 */
  id?: string
}

export const tidyPage: Page<TidyView> = definePage({
  kind: 'tidy',
  label: () => '分類の確認',
  icon: () => 'tag',
  save: () => ({ s: 'tidy' }),
  restore: () => ({ s: 'tidy' }),
  component: TidyPage,
})
