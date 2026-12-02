/*
 * 要素の大きさを受け取る仕組み。ResizeObserver をそのまま使うと、部品ごとに次のことを避ける必要がある。
 * - 通知の中で描き直すと、そのフレームで測り切れずにエラーになる
 * - 描かれていない要素（文書から外れた・display: none）は大きさ 0 で届く
 * - タブを別のウィンドウに出すと、本体の窓の ResizeObserver はその窓の描画に合わせて測らない
 * 隠したタブ（content-visibility: hidden）の中では通知が止まり、見せたときに大きさが変わっていれば届く。
 */
import { type Accessor, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import { requestFrame, winOf } from './dom'
import { useHost } from './host'

export interface Size {
  w: number
  h: number
}

export interface ResizeOptions {
  /**
   * true なら、通知を受けたフレームの描く前に呼ぶ。要素の style を直に書き換えて位置を合わせるだけの処理に使う。
   * Solid の値を書き換えると、開いたばかりの画面の描画などほかの描き直しも同じフレームに入り、測り切れずにエラーになる。
   * 省くと次のフレームに回す
   */
  sameFrame?: boolean
}

export interface ResizeWatch {
  observe(el: Element): void
  unobserve(el: Element): void
}

/** observe した要素の大きさが変わったら、変わった要素と通知を fn に渡す。置いた所が片付くと止める。 */
export function useResize(
  fn: (changed: ReadonlyMap<Element, ResizeObserverEntry>) => void,
  o: ResizeOptions = {},
): ResizeWatch {
  const host = useHost()
  const bound = new Map<Element, ResizeObserver>()
  const observers = new Map<Window, ResizeObserver>()
  let pending = new Map<Element, ResizeObserverEntry>()
  let cancel: (() => void) | undefined
  const deliver = () => {
    cancel = undefined
    const now = pending
    pending = new Map()
    for (const el of now.keys()) if (!bound.has(el)) now.delete(el)
    if (now.size) fn(now)
  }
  const notify = (entries: ResizeObserverEntry[]) => {
    for (const e of entries) if (e.target.checkVisibility()) pending.set(e.target, e)
    const [first] = pending.keys()
    if (!first) return
    if (o.sameFrame) deliver()
    else cancel ??= requestFrame(first, deliver)
  }
  const observerOf = (win: Window & typeof globalThis) => {
    let ro = observers.get(win)
    if (!ro) {
      ro = new win.ResizeObserver(notify)
      observers.set(win, ro)
    }
    return ro
  }
  const bind = (el: Element) => {
    const ro = observerOf(winOf(el))
    const was = bound.get(el)
    if (was === ro) return
    was?.unobserve(el)
    ro.observe(el)
    bound.set(el, ro)
  }
  // タブがほかの窓に移ったら、移った先の窓で測り直す。要素が移り終えてから付け直す
  createEffect(
    host,
    (h) =>
      requestFrame(h.doc, () => {
        for (const el of bound.keys()) bind(el)
        const used = new Set(bound.values())
        for (const [win, ro] of observers)
          if (!used.has(ro)) {
            ro.disconnect()
            observers.delete(win)
          }
      }),
    { defer: true },
  )
  onCleanup(() => {
    cancel?.()
    for (const ro of observers.values()) ro.disconnect()
    observers.clear()
    bound.clear()
  })
  return {
    observe: bind,
    unobserve(el) {
      bound.get(el)?.unobserve(el)
      bound.delete(el)
      pending.delete(el)
    },
  }
}

const sameSize = (a: Size | undefined, b: Size | undefined) => a?.w === b?.w && a?.h === b?.h

/** el の内側の大きさ。描かれていないあいだは前の値のまま。測るまでは undefined。 */
export function useSize(el: () => Element | null | undefined): Accessor<Size | undefined> {
  const [size, setSize] = createSignal<Size | undefined>(undefined, { equals: sameSize })
  const watch = useResize((changed) => {
    for (const e of changed.values()) setSize({ w: e.contentRect.width, h: e.contentRect.height })
  })
  const [mounted, setMounted] = createSignal(false)
  onSettled(() => {
    setMounted(true)
  })
  createEffect(
    () => (mounted() ? (el() ?? undefined) : undefined),
    (e) => {
      if (!e) return undefined
      watch.observe(e)
      return () => watch.unobserve(e)
    },
  )
  return size
}

/** 縦横比 ratio（幅 / 高さ）を保って box に収まる大きさ。幅は max より広げない。 */
export function contain(box: Size, ratio: number, max = Infinity): Size {
  const w = Math.max(0, Math.floor(Math.min(box.w, box.h * ratio, max)))
  return { w, h: Math.floor(w / ratio) }
}
