/*
 * 見えている所の近くの行だけを描く一覧の仕組み。行の位置を渡すと描く範囲を返し、先頭に見えている行を同じ位置に保つ。
 * 描いていない行の分は余白の高さで変わるため、ブラウザのスクロール位置の補正では保てない。行を並べる要素は補正から外す。
 */
import { type Accessor, createEffect, createMemo, createSignal, onSettled } from 'solid-js'
import { isElement } from './dom'
import { useResize } from './size'

export interface VisibleRowsOptions<K> {
  /** スクロールする枠 */
  scroll: () => HTMLElement | undefined
  count: () => number
  /** i 番の行の上端の位置。count を渡すと末尾の位置。i について増えていく値にする */
  offset: (i: number) => number
  /** i 番の行を見分ける値。先頭に見えている行を保つのに使う */
  key: (i: number) => K
  /** key の行のいまの番号。was は覚えたときの番号。行がなくなっていれば -1 */
  find: (key: K, was: number) => number
  /**
   * 一覧の中身。変わったら、スクロールしていなくても先頭の行を覚え直す。
   * 行の幅や高さが変わっただけでは覚え直さない。並べ直すたびに段の頭の行で覚え直すと、少しずつ前へずれていく
   */
  items?: () => unknown
  /** 見えている範囲を測る前に呼ぶ。行の高さなどを測る */
  measure?: () => void
  /** 行の位置が定まったか。定まるまでは先頭から first 行を描き、先頭の行を覚えない。省くと末尾の位置が 0 より大きいとき */
  ready?: () => boolean
  /** 見えている所の上下に、この画面数分だけ描いておく。省くと 1 */
  ahead?: number
  /** 行の位置が定まる前に描く行の数。省くと 40 */
  first?: number
}

export interface VisibleRows {
  /** 描く行の範囲。終わりの番号は含まない */
  range: Accessor<readonly [number, number]>
  /** 行を並べる要素に渡す ref */
  list: (el: HTMLElement) => void
  /** 0 番の行の上端にある要素に渡す ref。list の要素の上端と違うときだけ渡す */
  origin: (el: HTMLElement) => void
  /** 見えている範囲を測り直す。スクロールと大きさの変化では自動で呼ぶ */
  update: () => void
  /** 覚えた先頭の行を、覚えたときと同じ位置に戻す。行の位置を変えたあとに呼ぶ */
  restore: () => void
  /**
   * これから行の位置が変わるので、スクロールするまで先頭の行を同じ位置に保つ。
   * 描いた行の高さを測り直して位置が変わったときも、そのたびに戻す
   */
  hold: () => void
  /** 見えている所の上端の、0 番の行の上端からの位置 */
  visibleTop: () => number
}

/** pred が初めて true になる [lo, hi) の番号。なければ hi。pred は番号について false から true に変わるものにする */
function firstWhere(lo: number, hi: number, pred: (i: number) => boolean) {
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (pred(mid)) hi = mid
    else lo = mid + 1
  }
  return lo
}

export function useVisibleRows<K>(o: VisibleRowsOptions<K>): VisibleRows {
  const ahead = o.ahead ?? 1
  let listEl: HTMLElement | undefined
  let originEl: HTMLElement | undefined
  const origin = () => originEl ?? listEl
  const ready = () => (o.ready ? o.ready() : o.offset(o.count()) > 0)
  const [view, setView] = createSignal({ top: 0, bottom: 0 })

  const range = createMemo(
    () => {
      const n = o.count()
      if (!ready()) return [0, Math.min(n, o.first ?? 40)] as const
      const { top, bottom } = view()
      const a = firstWhere(0, n, (i) => o.offset(i + 1) > top)
      return [a, firstWhere(a, n, (i) => o.offset(i) >= bottom)] as const
    },
    { equals: (x, y) => x[0] === y[0] && x[1] === y[1] },
  )

  const visibleTop = () => {
    const s = o.scroll()
    const r = origin()
    return s && r ? s.getBoundingClientRect().top - r.getBoundingClientRect().top : 0
  }

  let anchor: { key: K; i: number; d: number; top: number; items: unknown } | undefined
  const take = (s: HTMLElement) => {
    const n = o.count()
    const vt = visibleTop()
    if (vt <= 0 || !n || !ready()) return undefined
    const i = Math.min(
      n - 1,
      firstWhere(0, n, (x) => o.offset(x + 1) > vt),
    )
    return { key: o.key(i), i, d: o.offset(i) - vt, top: s.scrollTop, items: o.items?.() }
  }
  const restore = () => {
    const k = anchor
    const s = o.scroll()
    if (!k || !s || !origin()?.isConnected) return
    const i = o.find(k.key, k.i)
    if (i < 0) return
    s.scrollTop += o.offset(i) - k.d - visibleTop()
    k.i = i
    k.top = s.scrollTop
    k.items = o.items?.()
  }
  let holding = false
  let heldNow = false
  createEffect(
    () => o.offset(o.count()),
    () => {
      if (holding) restore()
    },
  )
  const update = () => {
    const s = o.scroll()
    if (!s || !origin()?.isConnected) return
    heldNow = false
    o.measure?.()
    // measure の中で hold を呼んだときは、位置が変わる前に覚えた行を使い続ける
    if (!heldNow && (!anchor || anchor.top !== s.scrollTop || anchor.items !== o.items?.())) {
      anchor = take(s)
      holding = false
    }
    const top = visibleTop()
    const h = s.clientHeight
    setView({ top: top - h * ahead, bottom: top + h * (1 + ahead) })
  }

  const sized = useResize(update)
  onSettled(() => {
    const s = o.scroll()
    if (!s) return undefined
    // 一覧の上にあるものの大きさが変わると、スクロールしなくても位置がずれるので、中身の大きさの変化でも測り直す
    const watched = [s, s.firstElementChild].filter(isElement)
    for (const e of watched) sized.observe(e)
    s.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      for (const e of watched) sized.unobserve(e)
      s.removeEventListener('scroll', update)
    }
  })

  return {
    range,
    list: (el) => {
      if (listEl === el) return
      if (listEl) sized.unobserve(listEl)
      listEl = el
      el.style.overflowAnchor = 'none'
      sized.observe(el)
    },
    origin: (el) => {
      originEl = el
    },
    update,
    restore,
    hold: () => {
      holding = !!anchor
      heldNow = true
    },
    visibleTop,
  }
}
