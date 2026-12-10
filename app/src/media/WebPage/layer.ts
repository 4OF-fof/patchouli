import { createSignal } from 'solid-js'
import type { BrowserActions, PageLayer } from '../../backend/types'

/**
 * 外のページは本体の画面の下に置き、本体の画面に開けた穴から見せる。
 * 穴の上に重ねる表示は穴を塞いで、本体の画面のまま前に出す。
 * どちらも描く順（重ねる表示の中のページは、その表示のあと）に並べて送る。
 * 重ねる表示は、top layer に出ているもの（ダイアログ・ポップオーバー・通知など）と、data-cover を付けたものを毎回拾う。
 * data-cover="contents" を付けたものは、それ自体は透けているとみなし、子を重ねる表示にする。
 */
const holes = new Map<string, { el: HTMLElement; browser: BrowserActions }>()
const COVERS = ':popover-open, dialog[open], [data-cover]'
let frame = 0
let sent = ''
let last: BrowserActions | undefined
const moved = new Set<() => void>()

// 別のウィンドウの表示は本体の窓の document にないので拾わない
const coversNow = () => [
  ...new Set(
    [...document.querySelectorAll<HTMLElement>(COVERS)]
      .flatMap((el) => (el.dataset.cover === 'contents' ? [...el.children] : [el]))
      .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })),
  ),
]

/** 大きさの変化を見ている重ねる表示 */
let observed = new Set<Element>()

const collect = (): PageLayer[] => {
  const covers = coversNow()
  for (const el of covers) if (!observed.has(el)) sized.observe(el)
  for (const el of observed) if (!covers.includes(el)) sized.unobserve(el)
  observed = new Set(covers)
  const depth = (el: Element) => covers.filter((c) => c !== el && c.contains(el)).length
  const items: { el: Element; hole: boolean }[] = [
    ...[...holes.values()].map(({ el }) => ({ el, hole: true })),
    ...covers.map((el) => ({ el, hole: false })),
  ]
  return items
    .map((it) => ({ ...it, depth: depth(it.el) }))
    .toSorted((a, b) => a.depth - b.depth || Number(b.hole) - Number(a.hole))
    .flatMap(({ el, hole }) => {
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return []
      const radius = hole ? 0 : Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0
      return [{ hole, x: r.left, y: r.top, width: r.width, height: r.height, radius }]
    })
}

const tick = () => {
  frame = 0
  for (const f of moved) f()
  if (!holes.size && !moved.size) unwatch()
  const b = holes.values().next().value?.browser ?? last
  if (!b) return
  last = b
  const layers = holes.size ? collect() : []
  const now = JSON.stringify(layers)
  if (now !== sent) {
    sent = now
    b.layer(layers).catch((e: unknown) => console.warn('外のページの重なりを変えられない', e))
  }
}

const kick = () => {
  if (!frame) frame = requestAnimationFrame(tick)
}

/*
 * 外のページの上のカーソルの動きは本体の画面に届かない。本体の画面から出たら、戻るまで位置を聞きに行く。
 * 窓の外にいるあいだは、戻ってくるのを待つだけなので間を空ける。
 */
const [pointer, setPointer] = createSignal<{ x: number; y: number }>()
/** 外のページの上にあるカーソルの位置。本体の画面の上にあるときはない。 */
export const pagePointer = pointer
const ASK_OVER = 80
const ASK_AWAY = 400
let asking = 0
const ask = () => {
  const round = asking
  const b = holes.values().next().value?.browser ?? last
  if (!b) return stopAsking()
  b.pointer().then(
    (p) => {
      if (asking !== round) return
      setPointer(p ?? undefined)
      asking = window.setTimeout(ask, p ? ASK_OVER : ASK_AWAY)
    },
    (e: unknown) => {
      console.warn('カーソルの位置を読めない', e)
      stopAsking()
    },
  )
}
const stopAsking = () => {
  clearTimeout(asking)
  asking = 0
  setPointer(undefined)
}
const left = (e: PointerEvent) => {
  if (e.relatedTarget || asking || !holes.size) return
  asking = window.setTimeout(ask, ASK_OVER)
}

// 位置だけが変わったときは知らせがないので、大きさ・スクロール・画面の書き換えのたびに確かめる
const sized = new ResizeObserver(kick)
const changed = new MutationObserver(kick)
let watching = false
const watch = () => {
  if (watching) return
  watching = true
  window.addEventListener('scroll', kick, { capture: true, passive: true })
  window.addEventListener('resize', kick)
  document.addEventListener('transitionend', kick, true)
  document.addEventListener('animationend', kick, true)
  document.addEventListener('toggle', kick, true)
  document.addEventListener('pointerout', left)
  document.addEventListener('pointerover', stopAsking)
  changed.observe(document.body, { subtree: true, childList: true, attributes: true })
}
const unwatch = () => {
  if (!watching) return
  watching = false
  window.removeEventListener('scroll', kick, { capture: true })
  window.removeEventListener('resize', kick)
  document.removeEventListener('transitionend', kick, true)
  document.removeEventListener('animationend', kick, true)
  document.removeEventListener('toggle', kick, true)
  for (const el of observed) sized.unobserve(el)
  observed = new Set()
  document.removeEventListener('pointerout', left)
  document.removeEventListener('pointerover', stopAsking)
  stopAsking()
  changed.disconnect()
}

/** 穴や重ねる表示が動いたかもしれないときに呼ぶ。返した関数で呼ぶのをやめる。 */
export function onLayout(f: () => void) {
  moved.add(f)
  watch()
  return () => {
    moved.delete(f)
    kick()
  }
}

/** 外のページを見せる穴。el が出ている間だけ置く。 */
export function setHole(key: string, el: HTMLElement | undefined, browser?: BrowserActions) {
  const was = holes.get(key)?.el
  if (was && was !== el) sized.unobserve(was)
  if (el && browser) {
    holes.set(key, { el, browser })
    sized.observe(el)
    watch()
  } else holes.delete(key)
  kick()
}
