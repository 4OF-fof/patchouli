import type { View } from '../../app/view'

/** 新しいタブを開く先。views を開いたタブを作って出す */
export type Into = (views: View[]) => void

/** 開く所。newTab が true なら新しいタブに開き、Into なら、いまのタブの段を引き継がずにそれで開く。 */
export interface OpenIn {
  newTab?: boolean | Into
}

/** o に従って v を開く。新しいタブは tab で作り、新しいタブでなければ here で開く。 */
export function openIn(o: OpenIn | undefined, v: View, tab: Into, here: () => void) {
  const into = o?.newTab
  if (typeof into === 'function') into([v])
  else if (into) tab([v])
  else here()
}

/** 中クリックで、open に新しいタブを渡して開く。押したときの自動スクロールは止める。 */
export const middleClick = (open: (o: OpenIn) => void) => ({
  onMouseDown: (e: MouseEvent) => {
    if (e.button === 1) e.preventDefault()
  },
  onAuxClick: (e: MouseEvent) => {
    if (e.button !== 1) return
    e.preventDefault()
    open({ newTab: true })
  },
})
