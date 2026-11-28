import type { Accessor } from 'solid-js'
import { setCover } from '@patchouli/ui'

/** 窓の画面の下に別の表示（外のページなど）を置く使う側が、外郭に渡すもの。 */
export interface Underlay {
  /** el をその表示より前に出す。返す関数で外す。 */
  cover: (el: HTMLElement) => () => void
  /** その表示の上にあるカーソルの、窓の中の位置。窓の画面の上にあるときはない。 */
  pointer: Accessor<{ x: number; y: number } | undefined>
}

let under: Underlay = { cover: () => () => {}, pointer: () => undefined }

/** 外郭と部品に、窓の画面の下に置く表示を渡す。最初の描画より前に呼ぶ。 */
export function connect(u: Underlay) {
  under = u
  setCover(u.cover)
}

export const cover = (el: HTMLElement) => under.cover(el)

export const underPointer = () => under.pointer()
