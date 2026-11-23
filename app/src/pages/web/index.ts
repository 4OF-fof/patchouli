import { hostOf } from '../../plugins/links'
import { type Page, definePage, str } from '../../shell/page'
import { LegacyPage } from '../legacy'

export interface WebView {
  s: 'web'
  url: string
}

export const webPage: Page<WebView> = definePage({
  kind: 'web',
  label: (v) => hostOf(v.url) ?? 'ウェブページ',
  icon: () => 'link',
  restore: (x) => {
    const url = str(x.url)
    return url && /^https?:\/\//i.test(url) ? { s: 'web', url } : undefined
  },
  component: LegacyPage,
})
