import type { Band } from '../../plugins/sdk'
import styles from './band.module.css'

/** スクリプトが帯に置く要素の入れ物。入れ物は帯に並ばず、中身だけが並ぶ。 */
export const createBand = (): Band => {
  const meta = document.createElement('span')
  const tools = document.createElement('span')
  meta.className = styles.band
  tools.className = styles.band
  return { meta, tools }
}
