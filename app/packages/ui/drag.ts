/*
 * 押して動かす操作の共通の流れ。ポインターの捕捉・動かし始める距離・終わったあとの click の扱いをまとめる。
 * 押してすぐ捕まえると、離したときの click が中のボタンに届かなくなる。動かすまで待つものは、動かし始めてから捕まえる。
 */
import { isElement, isNode, requestFrame, winOf } from './dom'

/** 押した位置からこの距離（px）動かしたら、離したときの click を捨てる */
const MOVED = 4

export interface DragOptions {
  /** この距離（px）動かしたら始める。0 なら押したときに始める。省くと 4 */
  slop?: number
  /** 始めたとき。false を返すと運ばない */
  start?: (e: PointerEvent) => boolean | void
  move?: (e: PointerEvent) => void
  /** 終わったとき。離したときは pointerup、やめたとき（pointercancel・Esc・窓の外で離した）は undefined。始めていなければ呼ばない */
  end?: (up: PointerEvent | undefined) => void
  /** move を 1 フレームに 1 回にまとめる。離す前に最後の動きを渡す */
  perFrame?: boolean
  /** Esc でやめる。動かしたあとなら、離したときの click も捨てる */
  escape?: boolean
}

/**
 * 続く click を 1 回だけ捨てる。ドラッグを終えたときや、開いた元のボタンを押して一覧を閉じたときに使う。
 * 呼んだ部品が消えても捨てる。within を渡すと、その要素の中の click だけを捨てる。click の前に次の操作を始めたら何もしない
 */
export function swallowClick(win: Window, within?: Element) {
  const at = win.performance.now()
  const off = () => {
    win.removeEventListener('click', onClick, true)
    win.removeEventListener('pointerdown', onNext, true)
    win.removeEventListener('keydown', onNext, true)
  }
  const onClick = (e: MouseEvent) => {
    off()
    if (within && !(isNode(e.target) && within.contains(e.target))) return
    e.preventDefault()
    e.stopPropagation()
  }
  // 呼んだときに配っている最中の押下は、次の操作に数えない
  const onNext = (e: Event) => {
    if (e.timeStamp > at) off()
  }
  win.addEventListener('click', onClick, true)
  win.addEventListener('pointerdown', onNext, true)
  win.addEventListener('keydown', onNext, true)
}

/** pointerdown から呼ぶ。主ボタンだけを扱う */
export function startDrag(e: PointerEvent, o: DragOptions) {
  const el = e.currentTarget
  if (e.button !== 0 || !isElement(el)) return
  const win = winOf(el)
  const doc = el.ownerDocument
  const slop = o.slop ?? 4
  let started = false
  let moved = false
  let select: string | undefined
  let last: PointerEvent | undefined
  let frame: (() => void) | undefined

  const flush = () => {
    frame?.()
    frame = undefined
    const m = last
    last = undefined
    if (m) o.move?.(m)
  }
  const begin = (m: PointerEvent) => {
    if (o.start?.(m) === false) return false
    started = true
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      // 押したままでなくなっていれば捕まえない。続く pointermove で終える
    }
    // 動かすまで待つあいだに文字を選び始めていることがあるので、消して運ぶあいだは選ばない
    if (slop > 0) {
      win.getSelection()?.removeAllRanges()
      select = doc.body.style.userSelect
      doc.body.style.userSelect = 'none'
    }
    return true
  }
  const stop = () => {
    win.removeEventListener('pointermove', onMove, true)
    win.removeEventListener('pointerup', onUp, true)
    win.removeEventListener('pointercancel', onCancel, true)
    win.removeEventListener('keydown', onKey, true)
    win.removeEventListener('blur', cancel)
    frame?.()
    frame = undefined
    if (select !== undefined) doc.body.style.userSelect = select
  }
  const cancel = () => {
    stop()
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId)
    if (started) o.end?.(undefined)
  }
  const onMove = (m: PointerEvent) => {
    if (m.pointerId !== e.pointerId) return
    // 窓の外で離したときは、戻ってきたところでやめる
    if (!(m.buttons & 1)) return cancel()
    const far = Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY)
    if (far >= MOVED) moved = true
    if (!started) {
      if (far < slop) return
      if (!begin(m)) return stop()
    }
    if (!o.perFrame) return o.move?.(m)
    last = m
    frame ??= requestFrame(el, flush)
  }
  const onUp = (u: PointerEvent) => {
    if (u.pointerId !== e.pointerId) return
    if (started) flush()
    stop()
    if (!started) return
    if (moved) swallowClick(win)
    o.end?.(u)
  }
  const onCancel = (c: PointerEvent) => {
    if (c.pointerId === e.pointerId) cancel()
  }
  const onKey = (k: KeyboardEvent) => {
    if (!o.escape || !started || k.key !== 'Escape' || k.defaultPrevented) return
    k.preventDefault()
    k.stopPropagation()
    cancel()
    if (moved) swallowClick(win)
  }
  win.addEventListener('pointermove', onMove, true)
  win.addEventListener('pointerup', onUp, true)
  win.addEventListener('pointercancel', onCancel, true)
  win.addEventListener('keydown', onKey, true)
  win.addEventListener('blur', cancel)
  if (slop <= 0 && !begin(e)) stop()
}
