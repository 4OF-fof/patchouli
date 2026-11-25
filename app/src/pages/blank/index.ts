import { type Page, definePage } from '../../shell/page'
import { BlankPage } from './BlankPage'

/** 新しいタブ。ほかの画面を開くと、この段は外す。 */
export interface BlankView {
  s: 'blank'
}

export const blankPage: Page<BlankView> = definePage({
  kind: 'blank',
  label: () => '新しいタブ',
  icon: () => 'plus',
  restore: () => ({ s: 'blank' }),
  component: BlankPage,
})
