import type { View } from '../../app/view'

/** 新しいタブを開く先。views を開いたタブを作って出す */
export type Into = (views: View[]) => void

let pending: boolean | Into = false

/** 開く処理の中で呼ぶ。新しいタブで開いている最中なら true か、開く先。 */
export const inNewTab = () => pending

/**
 * open の中で開く画面を、新しいタブに開く。into を渡すと、いまのタブの段を引き継がずに into で開く。
 * 「新しいタブで」を引数で渡すと、画面ごとの onOpen〜 をすべて変えることになるので、呼んでいるあいだだけ印を立てる。
 */
export function asNewTab(open: () => void, into: true | Into = true) {
  const was = pending
  pending = into
  try {
    open()
  } finally {
    pending = was
  }
}

/** 中クリックで open を新しいタブに開く。押したときの自動スクロールは止める。 */
export const middleClick = (open: () => void) => ({
  onMouseDown: (e: MouseEvent) => {
    if (e.button === 1) e.preventDefault()
  },
  onAuxClick: (e: MouseEvent) => {
    if (e.button !== 1) return
    e.preventDefault()
    asNewTab(open)
  },
})
