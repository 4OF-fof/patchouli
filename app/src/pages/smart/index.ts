import { type Page, definePage, str } from '../../shell/page'
import { SmartPage } from './SmartPage'

export interface SmartView {
  s: 'smart'
  /** スマートフォルダの ID */
  id: string
  /** 作ったばかりのとき。名前を入力できるようにし、絞り込みの列を開く */
  editing?: boolean
}

export const smartPage: Page<SmartView> = definePage({
  kind: 'smart',
  label: (v, { smartFolders }) => smartFolders().find((f) => f.id === v.id)?.name ?? 'スマートフォルダ',
  icon: () => 'smartFolder',
  save: (v) => ({ s: 'smart', id: v.id }),
  restore: (x, { smartFolders }) => {
    const id = str(x.id)
    return id && smartFolders().some((f) => f.id === id) ? { s: 'smart', id } : undefined
  },
  keep: (v, { smartFolders }) => (smartFolders().some((f) => f.id === v.id) ? v : undefined),
  component: SmartPage,
})
