/*
 * 並んだ項目のあいだでフォーカスを移す仕組み。一覧・メニュー・タブ・ツールバーなどの矢印キーに使う。
 * どのキーで移るか・端で折り返すかは使う側が決める。
 */
import { currentOf } from './press'

export interface MoveOptions {
  /** 端から先へ進むと反対の端に戻る */
  wrap?: boolean
  /** いまの位置。省くとフォーカスのある項目 */
  at?: number
  /** 先頭より前へ戻るときに移る要素（一覧の上の検索欄など） */
  before?: HTMLElement
}

export interface RoveOptions extends MoveOptions {
  /** 移るキー。x は ← →、y は ↑ ↓、both は両方。省くと y */
  axis?: 'x' | 'y' | 'both'
  /** Home・End で端へ移る */
  edges?: boolean
}

/** フォーカスを移し、見えるところまで送る */
export function focusInView(el: HTMLElement) {
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

/**
 * items の中で、いまの項目から by だけ先（first・last なら端）の項目へフォーカスを移し、その項目を返す。
 * いまの項目がなければ、先へ進むときは先頭、戻るときは末尾に移る
 */
export function moveFocus(items: readonly HTMLElement[], by: number | 'first' | 'last', o: MoveOptions = {}) {
  const n = items.length
  if (!n) return undefined
  const doc = items[0]?.ownerDocument
  const active = doc && currentOf(doc)
  const now = o.at ?? items.findIndex((i) => i === active)
  // before にフォーカスがあるときは、先頭の 1 つ前にいるとみなす
  const onBefore = now < 0 && !!o.before && active === o.before
  let next: number
  if (by === 'first') next = 0
  else if (by === 'last') next = n - 1
  else if (now < 0 && !onBefore) next = by > 0 ? 0 : n - 1
  else if (now + by < 0 && o.before) {
    focusInView(o.before)
    return o.before
  } else next = o.wrap ? (((now + by) % n) + n) % n : Math.max(0, Math.min(now + by, n - 1))
  const el = items[next]
  if (el) focusInView(el)
  return el
}

const STEPS = {
  x: { ArrowLeft: -1, ArrowRight: 1 },
  y: { ArrowUp: -1, ArrowDown: 1 },
  both: { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 },
} as const satisfies Record<string, Record<string, number>>

/** keydown から呼ぶ。移るキーなら moveFocus して既定の動きを止め、移った項目を返す。ほかのキーなら何もしない */
export function rove(e: KeyboardEvent, items: readonly HTMLElement[], o: RoveOptions = {}) {
  const steps: Partial<Record<string, number>> = STEPS[o.axis ?? 'y']
  const by = steps[e.key] ?? (o.edges && e.key === 'Home' ? 'first' : o.edges && e.key === 'End' ? 'last' : undefined)
  if (by === undefined) return undefined
  e.preventDefault()
  return moveFocus(items, by, o)
}
