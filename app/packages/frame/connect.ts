import type { Accessor } from 'solid-js'

/**
 * 窓の画面の下に別の表示（外のページなど）を置く使う側が、外郭に渡すもの。
 * その表示より前に出すものは、top layer に出すか data-cover を付ける。
 */
export interface Underlay {
  /** その表示の上にあるカーソルの、窓の中の位置。窓の画面の上にあるときはない。 */
  pointer: Accessor<{ x: number; y: number } | undefined>
}

let under: Underlay = { pointer: () => undefined }

/** 外郭に、窓の画面の下に置く表示を渡す。最初の描画より前に呼ぶ。 */
export function connect(u: Underlay) {
  under = u
}

export const underPointer = () => under.pointer()
