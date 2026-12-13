export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, '')
  } catch {
    return undefined
  }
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
