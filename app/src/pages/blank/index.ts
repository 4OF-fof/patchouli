import { type Page, definePage } from '../../shell/page'
import { BlankPage } from './BlankPage'

/** 本体の窓のタブがなくなったときに置いておく、空のタブの段。画面には出さず、ほかの画面を開くとこの段は外す。 */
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
