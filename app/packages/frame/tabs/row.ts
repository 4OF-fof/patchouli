import { createSignal, onCleanup, onSettled } from 'solid-js'
import { isHTMLElement } from '@patchouli/ui'
import type { TabAction } from './TabMenu'
import { ghostOf } from './ghost'
import type { TabEntry, TabStripProps } from './TabStrip'

/** 押してから、並び替えのドラッグとみなすまでに動かす距離（px）。 */
const SLOP = 4
/** 列の横（縦の列なら上下）にこれだけ離れたら、列の外へ運んでいるとみなす（px）。 */
const AWAY = 16

const swallow = (c: MouseEvent) => {
  c.stopPropagation()
  c.preventDefault()
}

const [carried, setCarried] = createSignal(false)
/** タブを運んでいるあいだ true。どの窓のタブの列・ペインのタブ・つまみから運んでも立つ。 */
export const carrying = carried

export interface Drag {
  /** つかんだタブの番号。 */
  from: number
  /** 離したら入る番号。 */
  to: number
  /** つかんだタブを、押したところから動かした量（px）。 */
  by: number
  /** つかんだタブの大きさと、隣との間。ほかのタブは、この分だけよける。 */
  size: number
  /** 列の外へ引き出している。 */
  lifted?: boolean
}

export interface DragHandlers {
  onDrag: (d: Drag | undefined) => void
  onDrop: (d: Drag) => void
  /** 列の外へ運んでいるあいだの位置（画面の上の位置）。列に戻ったら undefined */
  onAway?: (at: { x: number; y: number } | undefined) => void
  /** 列の外か窓の外で離したとき。位置は画面の上の位置 */
  onDropAway?: (x: number, y: number) => void
  /** タブを運ぶドラッグ。動かしているあいだ carrying を立てる */
  carry?: boolean
  /** 並びの向きにも、列の端から離れたら引き出したとみなす。すぐ外に別の受け口がある短い列（ピンの欄）に使う */
  bounded?: boolean
}

const rectsOf = (list: HTMLElement) =>
  [...list.querySelectorAll(':scope > [data-tab]')].map((el) => el.getBoundingClientRect())

/** 列と直角の向きに、列から離れているか。bounded なら、並びの向きに端から離れたときも。 */
const offList = (list: HTMLElement, axis: 'x' | 'y', x: number, y: number, bounded = false) => {
  const r = list.getBoundingClientRect()
  const offY = y < r.top - AWAY || y > r.bottom + AWAY
  const offX = x < r.left - AWAY || x > r.right + AWAY
  return (axis === 'x' ? offY : offX) || (bounded && (axis === 'x' ? offX : offY))
}

/**
 * ほかのタブの列か、タブを受ける所（ピンの欄）の上にあるか。列どうしが近いと、離れたとみなす幅が隣の列にかかるため。
 * つかんだタブはカーソルに付いて動くので、その下にあるものを見る
 */
const overOther = (list: HTMLElement, dragged: HTMLElement, x: number, y: number) => {
  const under = list.ownerDocument.elementsFromPoint(x, y).find((e) => !dragged.contains(e))
  const at = under?.closest('[role="tablist"], [data-tab-drop]')
  return !!at && at !== list
}

const offWindow = (w: Window, p: PointerEvent) =>
  p.clientX < 0 || p.clientY < 0 || p.clientX > w.innerWidth || p.clientY > w.innerHeight

/**
 * タブの列の中で、押したタブを動かす。列の中では並びの向きにだけ動かし、ほかは入る場所を空けるようによける。
 * 列の外へ引き出したら、写しをカーソルに付けて動かし、onAway に位置を渡す。そこで離したら onDropAway を呼ぶ。
 * 動かさずに離したときは、ふつうの押下のままにする。
 */
export function dragTab(e: PointerEvent, from: number, list: HTMLElement, axis: 'x' | 'y', h: DragHandlers) {
  const el = e.currentTarget
  const win = list.ownerDocument.defaultView
  if (e.button !== 0 || !isHTMLElement(el) || !win) return
  const pos = (p: PointerEvent) => (axis === 'x' ? p.clientX : p.clientY)
  const start = pos(e)
  const rects = rectsOf(list)
  const lo = (r: DOMRect) => (axis === 'x' ? r.left : r.top)
  const hi = (r: DOMRect) => (axis === 'x' ? r.right : r.bottom)
  const self = rects[from]
  const [a, b] = rects
  if (!self) return
  const size = hi(self) - lo(self) + (a && b ? lo(b) - hi(a) : 0)
  let d: Drag | undefined
  let ghost: ReturnType<typeof ghostOf> | undefined
  const edge = () => lo(list.getBoundingClientRect())
  const base = edge()
  const at = (p: PointerEvent) => {
    // 運び始めてから列が動いたら（空のピンの欄が開いたときなど）、その分を差し引いて押した時の位置と比べる
    const now = pos(p) - (edge() - base)
    const to = rects.filter((r, i) => i !== from && now > (lo(r) + hi(r)) / 2).length
    return { from, to, by: now - start, size }
  }
  let lifted = false
  const land = () => {
    ghost?.remove()
    ghost = undefined
    lifted = false
    h.onAway?.(undefined)
  }
  const move = (m: PointerEvent) => {
    if (!d && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < SLOP) return
    // 押したときに捕まえると、離したときの click が中のボタンに届かなくなるので、動かしてから捕まえる
    if (!d) {
      el.setPointerCapture(e.pointerId)
      if (h.carry) setCarried(true)
    }
    d = at(m)
    if (
      h.onAway &&
      (offWindow(win, m) ||
        offList(list, axis, m.clientX, m.clientY, h.bounded) ||
        overOther(list, el, m.clientX, m.clientY))
    ) {
      if (!lifted) ghost = ghostOf(el, self, e.clientX, e.clientY)
      lifted = true
      ghost?.move({ x: m.clientX, y: m.clientY }, { x: m.screenX, y: m.screenY }, offWindow(win, m))
      h.onDrag({ from, to: from, by: 0, size, lifted: true })
      h.onAway({ x: m.screenX, y: m.screenY })
      return
    }
    if (lifted) land()
    h.onDrag(d)
  }
  const stop = () => {
    win.removeEventListener('pointermove', move)
    win.removeEventListener('pointerup', up)
    win.removeEventListener('pointercancel', cancel)
    if (h.carry) setCarried(false)
  }
  const cancel = () => {
    stop()
    if (lifted) land()
    if (d) h.onDrag(undefined)
  }
  const up = (u: PointerEvent) => {
    stop()
    if (!d) return
    const away = lifted || offWindow(win, u)
    if (lifted) land()
    h.onDrag(undefined)
    if (away) h.onDropAway?.(u.screenX, u.screenY)
    else h.onDrop(at(u))
    // 離したときに起きる click で、タブを選んだことにしない
    win.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => win.removeEventListener('click', swallow, { capture: true }))
  }
  win.addEventListener('pointermove', move)
  win.addEventListener('pointerup', up)
  win.addEventListener('pointercancel', cancel)
}

/** ドラッグ中に、i 番目のタブをずらす量（px）。 */
export function shiftOf(d: Drag, i: number) {
  if (i === d.from) return d.by
  if (i < d.from && i >= d.to) return d.size
  if (i > d.from && i <= d.to) return -d.size
  return 0
}

export type TabMenuAt = { id: number; x: number; y: number; actions: TabAction[] }

/** ほかの列から運んできたタブを受ける、タブの列。 */
export interface TabSlots {
  /** 窓の中の位置で離したら入る番号。列の帯の上でなければ undefined */
  slotAt: (x: number, y: number) => number | undefined
  /** 入る番号に印を出す。undefined で消す */
  mark: (i: number | undefined) => void
}

/** タブの列の、右クリック・ドラッグでの並べ替え・運んできたタブの受け入れの受け持ち。サイドバーとペインのタブの列で使う。 */
export function createTabRow(props: TabStripProps, axis: 'x' | 'y', list: () => HTMLElement) {
  const [menu, setMenu] = createSignal<TabMenuAt>()
  const [drag, setDrag] = createSignal<Drag>()
  const [incoming, setIncoming] = createSignal<number>()
  const openMenu = (t: TabEntry, e: MouseEvent) => {
    const actions = (props.onAction && props.actions?.(t)) || []
    if (!actions.length) return
    e.preventDefault()
    setMenu({ id: t.id, x: e.clientX, y: e.clientY, actions })
  }
  const startDrag = (i: number, e: PointerEvent) => {
    const id = props.tabs[i]?.id
    if (id === undefined || !props.onMove) return
    dragTab(e, i, list(), axis, {
      onDrag: setDrag,
      onDrop: (d) => {
        if (d.to === d.from) return
        const others = props.tabs.filter((_, j) => j !== d.from)
        props.onMove?.(id, others[d.to]?.id)
      },
      onAway: props.onDragAway && ((at) => props.onDragAway?.(id, at)),
      onDropAway: props.onDropAway && ((x, y) => props.onDropAway?.(id, x, y)),
      carry: true,
    })
  }
  /** i 番目のタブに付ける transform。ドラッグしていないときは付けない。 */
  const shift = (i: number) => {
    const d = drag()
    if (!d) return undefined
    const by = shiftOf(d, i)
    return by ? `translate${axis === 'x' ? 'X' : 'Y'}(${by}px)` : undefined
  }
  const dragging = () => drag()?.from
  const lifted = () => (drag()?.lifted ? drag()?.from : undefined)
  /** i 番目のタブの前（last なら後ろ）に、運んできたタブが入る印を出すか。 */
  const dropAt = (i: number) => {
    const n = incoming()
    if (n === i) return 'before'
    return n === props.tabs.length && i === props.tabs.length - 1 ? 'after' : undefined
  }
  const slots: TabSlots = {
    slotAt: (x, y) => {
      const l = list()
      if (!l) return undefined
      const r = l.getBoundingClientRect()
      // 帯は窓の端の側にだけ広げる。中身の側に広げると、ペインの上端のタブの段に落とすものまで取ってしまう
      const [c, lo, hi] = axis === 'x' ? [y, r.top, r.bottom] : [x, r.left, r.right]
      if (c < lo - AWAY || c > hi) return undefined
      const p = axis === 'x' ? x : y
      return rectsOf(l).filter((t) => p > (axis === 'x' ? (t.left + t.right) / 2 : (t.top + t.bottom) / 2)).length
    },
    mark: setIncoming,
  }
  const receiving = () => incoming() !== undefined
  return { menu, setMenu, openMenu, startDrag, shift, dragging, lifted, dropAt, receiving, slots }
}

export type TabRow = ReturnType<typeof createTabRow>

/** 置いているあいだ、運んできたタブの受け口を渡しておく。 */
export function useSlots(props: TabStripProps, row: TabRow) {
  onSettled(() => {
    props.slots?.(row.slots)
  })
  onCleanup(() => props.slots?.(undefined))
}
