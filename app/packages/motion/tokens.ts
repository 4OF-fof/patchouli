import { reduced } from './reduced'

/** el で読んだトークン（CSS 変数）の値。 */
export function token(el: Element, name: `--${string}`): string {
  const view = el.ownerDocument.defaultView
  return view ? view.getComputedStyle(el).getPropertyValue(name).trim() : ''
}

/** CSS の時間を ms の数にする。本番のビルドは 200ms を .2s に縮めるので、単位を見て読む。 */
export function ms(value: string): number {
  const v = value.trim()
  const n = Number.parseFloat(v)
  if (!Number.isFinite(n)) return 0
  return v.endsWith('ms') || !v.endsWith('s') ? n : n * 1000
}

/** 時間のトークン（`--dur`・`--delay-tooltip` など）を el で読み、ms の数にする。 */
export function msOf(el: Element, name: `--${string}`): number {
  return ms(token(el, name))
}

export interface Timing {
  duration: number
  easing: string
}

/** 動きの長さ（省くと `--dur`）とイージング（`--ease`）を el で読む。 */
export function timing(el: Element, dur: `--dur${string}` = '--dur'): Timing {
  return { duration: msOf(el, dur), easing: token(el, '--ease') || 'ease' }
}

/** 外れた要素を、閉じる動き（`--dur-out`）のあいだ残す時間。動きを減らす設定では待たない。 */
export function leaveMs(el: Element = document.documentElement): number {
  return reduced(el) ? 0 : msOf(el, '--dur-out')
}
