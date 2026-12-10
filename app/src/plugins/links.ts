/*
 * URL ごとに受け持つもの。plugin.json の links で受け持つプラグインを探す。
 * ホスト名の決まりは src-tauri/core/src/plugin/mod.rs の host_matches と合わせる。
 */
import type { LinkInfo } from './types'

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, '')
  } catch {
    return undefined
  }
}

/** url に当てはまる links。いちばん長いホスト名のものを使う。 */
export function handlerOf<L extends LinkInfo>(links: ReadonlyMap<string, L>, url: string): L | undefined {
  let h = hostOf(url)
  while (h) {
    const l = links.get(h)
    if (l) return l
    const i = h.indexOf('.')
    h = i < 0 ? undefined : h.slice(i + 1)
  }
  return undefined
}

/** ページの OGP。src-tauri/core/src/link.rs の Page と合わせる。 */
export interface Page {
  url: string
  title?: string
  description?: string
  image?: string
}

/** サイトアイコンの PNG の一辺。src-tauri/core/src/link.rs の SITE_ICON と合わせる。 */
const SITE_ICON = 128

/** ショートカットのサムネイルがこの大きさなら、ページの画像でなくサイトアイコンとして表示する。 */
export const isSiteIcon = (width?: number | null, height?: number | null) => width === SITE_ICON && height === SITE_ICON
