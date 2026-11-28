import { type Frames, animate } from './animate'
import { reduced } from './reduced'
import { timing, token } from './tokens'

const FROM = {
  /** 下から少しせり上げる。画面やタブの中身 */
  rise: (r: number): Frames => ({ opacity: [0, 1], translate: [`0 ${r}px`, '0 0'] }),
  /** 上から下ろす。通知 */
  drop: (r: number): Frames => ({ opacity: [0, 1], translate: [`0 ${r * -1.5}px`, '0 0'] }),
}

/**
 * 要素を出す動きを 1 度だけ付ける。隠していた要素を見せ直したときに繰り返さないよう、CSS でなく Web Animations で動かす。
 * ずれは `--rise` で決める。動きを減らす設定では動かさない。
 */
export function enter(el: Element | undefined, how: keyof typeof FROM) {
  if (!el || reduced(el)) return
  animate(el, FROM[how](Number.parseFloat(token(el, '--rise')) || 0), timing(el))
}
