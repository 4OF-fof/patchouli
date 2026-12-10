import { createSignal, onCleanup, onSettled } from 'solid-js'
import { isHTMLElement, startDrag } from '@patchouli/ui'
import type { TabAction } from './TabMenu'
import { ghostOf } from './ghost'
import type { TabEntry, TabStripProps } from './TabStrip'
import styles from './sort.module.css'

/** 列の横（縦の列なら上下）にこれだけ離れたら、列の外へ運んでいるとみなす（px）。 */
const AWAY = 16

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
  /** 並びの向きにも、列の端から離れたら引き出したとみなす。すぐ外に別の受け口がある短い列（ピンの欄）と、1 つだけのつまみに使う */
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
  if (!isHTMLElement(el) || !win) return
  const pos = (p: PointerEvent) => (axis === 'x' ? p.clientX : p.clientY)
  const start = pos(e)
  const rects = rectsOf(list)
  const lo = (r: DOMRect) => (axis === 'x' ? r.left : r.top)
  const hi = (r: DOMRect) => (axis === 'x' ? r.right : r.bottom)
  const self = rects[from]
  const [a, b] = rects
  if (!self) return
  const size = hi(self) - lo(self) + (a && b ? lo(b) - hi(a) : 0)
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
  startDrag(e, {
    perFrame: true,
    start: () => {
      if (h.carry) setCarried(true)
    },
    move: (m) => {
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
      h.onDrag(at(m))
    },
    end: (u) => {
      if (h.carry) setCarried(false)
      const away = lifted || (u && offWindow(win, u))
      if (lifted) land()
      h.onDrag(undefined)
      if (!u) return
      if (away) h.onDropAway?.(u.screenX, u.screenY)
      else h.onDrop(at(u))
    },
  })
}

/** ドラッグ中に、i 番目のタブをずらす量（px）。 */
function shiftOf(d: Drag, i: number) {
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

export interface SortRowOptions<Id> {
  /** つかめる行の id。列の中の [data-tab] の要素と同じ順にする */
  ids: () => readonly Id[]
  axis: 'x' | 'y'
  list: () => HTMLElement | undefined
  /** id の行を before の前に動かす。before がなければ末尾。なければ行はつかめない */
  onMove?: (id: Id, before: Id | undefined) => void
  /** id の行を列の外へ運んでいるあいだ。位置は画面の上の位置で、列に戻ったら undefined */
  onDragAway?: (id: Id, at: { x: number; y: number } | undefined) => void
  /** id の行を列の外か窓の外で離したとき。位置は画面の上の位置 */
  onDropAway?: (id: Id, x: number, y: number) => void
  carry?: boolean
  bounded?: boolean
  /** 運んできたタブを受ける範囲か。省くと列の帯 */
  accepts?: (x: number, y: number) => boolean
}

/**
 * ドラッグで並べ替える列と、ほかの列から運んできたタブの受け入れ。タブの列とピンの欄で使う。
 * 列の要素に listClass、行の要素に itemClass を付ける。置く側に合わせる見た目は --sort-z・--sort-raised で渡す
 */
export function createSortRow<Id>(o: SortRowOptions<Id>) {
  const [drag, setDrag] = createSignal<Drag>()
  const [incoming, setIncoming] = createSignal<number>()
  const grab = (i: number, e: PointerEvent) => {
    const id = o.ids()[i]
    const l = o.list()
    if (id === undefined || !l || !o.onMove) return
    dragTab(e, i, l, o.axis, {
      onDrag: setDrag,
      onDrop: (d) => {
        if (d.to === d.from) return
        const others = o.ids().filter((_, j) => j !== d.from)
        o.onMove?.(id, others[d.to])
      },
      onAway: o.onDragAway && ((at) => o.onDragAway?.(id, at)),
      onDropAway: o.onDropAway && ((x, y) => o.onDropAway?.(id, x, y)),
      carry: o.carry,
      bounded: o.bounded,
    })
  }
  /** i 番目の行に付ける transform。ドラッグしていないときは付けない。 */
  const shift = (i: number) => {
    const d = drag()
    if (!d) return undefined
    const by = shiftOf(d, i)
    return by ? `translate${o.axis === 'x' ? 'X' : 'Y'}(${by}px)` : undefined
  }
  const dragging = () => drag()?.from
  const lifted = () => (drag()?.lifted ? drag()?.from : undefined)
  /** i 番目の行の前（last なら後ろ）に、運んできたタブが入る印を出すか。 */
  const dropAt = (i: number) => {
    const n = incoming()
    if (n === i) return 'before'
    const count = o.ids().length
    return n === count && i === count - 1 ? 'after' : undefined
  }
  // 帯は窓の端の側にだけ広げる。中身の側に広げると、ペインの上端のタブの段に落とすものまで取ってしまう
  const band = (l: HTMLElement, x: number, y: number) => {
    const r = l.getBoundingClientRect()
    const [c, lo, hi] = o.axis === 'x' ? [y, r.top, r.bottom] : [x, r.left, r.right]
    return c >= lo - AWAY && c <= hi
  }
  const slots: TabSlots = {
    slotAt: (x, y) => {
      const l = o.list()
      if (!l || !(o.accepts ? o.accepts(x, y) : band(l, x, y))) return undefined
      const p = o.axis === 'x' ? x : y
      return rectsOf(l).filter((t) => p > (o.axis === 'x' ? (t.left + t.right) / 2 : (t.top + t.bottom) / 2)).length
    },
    mark: setIncoming,
  }
  const receiving = () => incoming() !== undefined
  return {
    startDrag: grab,
    shift,
    dragging,
    lifted,
    dropAt,
    receiving,
    slots,
    listClass: styles.list,
    itemClass: styles.item,
  }
}

export type SortRow = ReturnType<typeof createSortRow>

/** タブの列の、右クリック・ドラッグでの並べ替え・運んできたタブの受け入れの受け持ち。サイドバーとペインのタブの列で使う。 */
export function createTabRow(props: TabStripProps, axis: 'x' | 'y', list: () => HTMLElement) {
  const [menu, setMenu] = createSignal<TabMenuAt>()
  const openMenu = (t: TabEntry, e: MouseEvent) => {
    const actions = (props.onAction && props.actions?.(t)) || []
    if (!actions.length) return
    e.preventDefault()
    setMenu({ id: t.id, x: e.clientX, y: e.clientY, actions })
  }
  const row = createSortRow({
    ids: () => props.tabs.map((t) => t.id),
    axis,
    list,
    get onMove() {
      return props.onMove
    },
    get onDragAway() {
      return props.onDragAway
    },
    get onDropAway() {
      return props.onDropAway
    },
    carry: true,
  })
  return { ...row, menu, setMenu, openMenu }
}

export type TabRow = ReturnType<typeof createTabRow>

/** 置いているあいだ、運んできたタブの受け口を give に渡しておく。 */
export function useSlots(give: (s: TabSlots | undefined) => void, row: SortRow) {
  onSettled(() => {
    give(row.slots)
  })
  onCleanup(() => give(undefined))
}
