import { type Frames, type Motion, animate, stopAll } from './animate'
import type { Timing } from './tokens'

/** origin の左上からの位置と大きさ */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** 要素とそれを見分ける値の組。並べ直す前と後で同じ値の要素を対応させる */
export type Keyed<K> = Iterable<readonly [K, Element]>

const TAG = 'flip'

/**
 * 要素のいまの位置と大きさを origin からの位置で覚える。並べ直す前に呼ぶ。
 * FLIP で動いている途中なら、その途中の姿を覚えて動きを止める。
 */
export function measure<K>(items: Keyed<K>, origin: Element): Map<K, Box> {
  const at = origin.getBoundingClientRect()
  const els: Element[] = []
  const out = new Map<K, Box>()
  for (const [k, el] of items) {
    const r = el.getBoundingClientRect()
    out.set(k, { x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height })
    els.push(el)
  }
  for (const el of els) stopAll(el, TAG)
  return out
}

/** 加わった要素を出す動き */
const APPEAR: Frames = { opacity: [0, 1], transform: ['scale(0.9)', 'none'] }

export interface FlipOptions extends Timing {
  /** 覚えていない要素（加わった要素）を、縮めた姿からフェードして出す。省くと動かさない */
  appear?: boolean
  /** この動きと同じ時刻から動かす */
  clock?: Motion
}

/** 並べ直したあとに呼び、要素を before で覚えた位置から今の位置へ動かす。大きさの違いは拡大と縮小で埋める。 */
export function flip<K>(items: Keyed<K>, origin: Element, before: ReadonlyMap<K, Box>, options: FlipOptions) {
  const at = origin.getBoundingClientRect()
  const { duration, easing, appear, clock } = options
  const pending: { el: Element; frames: Frames }[] = []
  for (const [k, el] of items) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) continue
    const b = before.get(k)
    let frames = appear ? APPEAR : undefined
    if (b) {
      const x = b.x - (r.left - at.left)
      const y = b.y - (r.top - at.top)
      if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && Math.abs(b.w - r.width) < 0.5 && Math.abs(b.h - r.height) < 0.5)
        continue
      frames = {
        transformOrigin: ['0 0', '0 0'],
        transform: [`translate(${x}px, ${y}px) scale(${b.w / r.width}, ${b.h / r.height})`, 'none'],
      }
    }
    if (!frames) continue
    pending.push({ el, frames })
  }
  const time = clock?.currentTime
  for (const { el, frames } of pending) {
    const m = animate(el, frames, { duration, easing, tag: TAG })
    if (time !== undefined) m.currentTime = time
  }
}
