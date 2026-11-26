import { ms } from './tokens'

const FROM = {
  /** 下から少しせり上げる。画面やタブの中身 */
  rise: (r: number): Keyframe => ({ opacity: 0, translate: `0 ${r}px` }),
  /** 上から下ろす。通知 */
  drop: (r: number): Keyframe => ({ opacity: 0, translate: `0 ${r * -1.5}px` }),
}

/**
 * 要素を出す動きを 1 度だけ付ける。隠していた要素を見せ直したときに繰り返さないよう、CSS でなく Web Animations で動かす。
 * index.css の止め方は効かないので、動きを減らす設定は自分で見る。
 */
export function enter(el: Element | undefined, how: keyof typeof FROM) {
  const doc = el?.ownerDocument
  const win = doc?.defaultView
  if (!el || !doc || !win || win.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const css = win.getComputedStyle(doc.documentElement)
  const num = (name: string) => Number.parseFloat(css.getPropertyValue(name)) || 0
  el.animate([FROM[how](num('--rise')), { opacity: 1, translate: '0 0' }], {
    duration: ms(css.getPropertyValue('--dur')),
    easing: css.getPropertyValue('--ease'),
  })
}
