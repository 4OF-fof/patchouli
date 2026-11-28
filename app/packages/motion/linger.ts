import type { Motion } from './animate'

export interface LingerOptions {
  /** 戻す先 */
  parent: Node
  /** この要素の前に戻す。省くと parent の最後に置く */
  before?: Node | null
  /** 外す属性。一覧の要素として数えられたり、操作の対象として探されたりしないようにする */
  drop?: readonly string[]
}

/**
 * 外された要素（またはその写し）を、消える動きのあいだだけ parent に戻す。読み上げと操作からは外す。
 * play で付けた動きが終わるか止まったら外す。
 */
export function linger(el: HTMLElement, options: LingerOptions, play: (el: HTMLElement) => Motion): Motion {
  for (const k of options.drop ?? []) el.removeAttribute(k)
  el.setAttribute('aria-hidden', 'true')
  el.inert = true
  el.style.pointerEvents = 'none'
  options.parent.insertBefore(el, options.before ?? null)
  const m = play(el)
  void m.finished.then(() => el.remove())
  return m
}
