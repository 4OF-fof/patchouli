import { type Page, definePage } from '../../shell/page'
import { LegacyPage } from '../legacy'

export interface EditionView {
  s: 'edition'
}

export const editionPage: Page<EditionView> = definePage({
  kind: 'edition',
  label: () => 'ホーム',
  icon: () => 'home',
  restore: () => ({ s: 'edition' }),
  component: LegacyPage,
})
