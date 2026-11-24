import { createEffect, createSignal, onCleanup } from 'solid-js'
import { Portal } from '@solidjs/web'
import { useHost } from '../../window/host'
import styles from './Scrollbar.module.css'

type Axis = 'x' | 'y'

interface Bar {
  el: Element
  axis: Axis
}

interface Shape {
  /** つまみを動かす溝の位置（窓の座標） */
  left: number
  top: number
  width: number
  height: number
  /** 溝の中のつまみの位置と長さ */
  at: number
  size: number
}

const MIN_THUMB = 24
/** 端からこの距離（px）にカーソルが来たら出す */
const NEAR = 24
/** スクロールが止まってから隠すまで（ms） */
const IDLE = 900
const THICK = 10
const INSET = 3
const GAP = 2

const scrolls = (v: string) => v === 'auto' || v === 'scroll'
const TOP_LAYER = ':popover-open, dialog'
/** タブの列はスクロールバーを出さない */
const BARE = '[role="tablist"]'

const shapeOf = ({ el, axis }: Bar): Shape | undefined => {
  const y = axis === 'y'
  const len = y ? el.clientHeight : el.clientWidth
  const full = y ? el.scrollHeight : el.scrollWidth
  if (!el.isConnected || full <= len + 1) return undefined
  const r = el.getBoundingClientRect()
  const left = r.left + el.clientLeft
  const top = r.top + el.clientTop
  const box = y
    ? { left: left + el.clientWidth - THICK - GAP, top: top + INSET, width: THICK, height: el.clientHeight - INSET * 2 }
    : { left: left + INSET, top: top + el.clientHeight - THICK - GAP, width: el.clientWidth - INSET * 2, height: THICK }
  const room = y ? box.height : box.width
  const size = Math.max(MIN_THUMB, (room * len) / full)
  const pos = y ? el.scrollTop : el.scrollLeft
  return { ...box, size, at: ((room - size) * pos) / (full - len) }
}

/** カーソルの下から、端の近くにカーソルがあるスクロールする要素を探す。メニューやダイアログの中は探さない */
const barAt = (t: Element | null, x: number, y: number): Bar | undefined => {
  for (let el = t; el?.parentElement; el = el.parentElement) {
    if (el.matches(TOP_LAYER)) return undefined
    const tall = el.scrollHeight > el.clientHeight + 1
    const wide = el.scrollWidth > el.clientWidth + 1
    if ((!tall && !wide) || el.matches(BARE)) continue
    const s = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    const right = r.left + el.clientLeft + el.clientWidth
    const bottom = r.top + el.clientTop + el.clientHeight
    if (tall && scrolls(s.overflowY) && x <= right && right - x < NEAR) return { el, axis: 'y' }
    if (wide && scrolls(s.overflowX) && y <= bottom && bottom - y < NEAR) return { el, axis: 'x' }
  }
  return undefined
}

/**
 * page の中でスクロールする要素に、内容に重ねる細いつまみを出す。スクロールしているあいだと、カーソルが端に近づいたときだけ出す。
 * 要素ごとに部品で包まず、窓ごとに 1 つ置いて委譲で拾う。メニューとダイアログの中は、細い標準のスクロールバーのままにする。
 */
export function ScrollbarHost() {
  const host = useHost()
  const [bar, setBar] = createSignal<Bar>()
  const [shape, setShape] = createSignal<Shape>()
  const [scrolling, setScrolling] = createSignal(false)
  const [near, setNear] = createSignal(false)
  const [dragging, setDragging] = createSignal(false)
  let el!: HTMLDivElement
  let idle: ReturnType<typeof setTimeout> | undefined
  let frame = 0
  // 要素ごとの前回の位置。どちらの向きにスクロールしたかを見る
  const last = new WeakMap<Element, { x: number; y: number }>()

  const show = (b: Bar | undefined) => {
    const s = b && shapeOf(b)
    setBar(s ? b : undefined)
    setShape(s)
    if (s && !el.matches(':popover-open')) el.showPopover()
  }
  const onScroll = (e: Event) => {
    const t = e.target
    if (!(t instanceof Element) || t.closest(TOP_LAYER) || t.matches(BARE)) return
    const now = { x: t.scrollLeft, y: t.scrollTop }
    const was = last.get(t)
    last.set(t, now)
    const axis: Axis = was ? (was.y !== now.y ? 'y' : 'x') : t.scrollHeight > t.clientHeight + 1 ? 'y' : 'x'
    const b = bar()
    show(b && b.el === t && b.axis === axis ? b : { el: t, axis })
    setScrolling(true)
    clearTimeout(idle)
    idle = setTimeout(() => setScrolling(false), IDLE)
  }
  const onMove = (e: PointerEvent) => {
    if (dragging() || frame) return
    const { target, clientX, clientY } = e
    frame = requestAnimationFrame(() => {
      frame = 0
      if (target instanceof Node && el.contains(target)) return
      const b = barAt(target instanceof Element ? target : null, clientX, clientY)
      setNear(!!b)
      if (b) show(b.el === bar()?.el && b.axis === bar()?.axis ? bar() : b)
    })
  }
  const onLeave = (e: PointerEvent) => {
    if (!e.relatedTarget) setNear(false)
  }
  const hide = () => show(undefined)

  createEffect(host, ({ doc, win }) => {
    doc.addEventListener('scroll', onScroll, { capture: true, passive: true })
    doc.addEventListener('pointermove', onMove, { passive: true })
    doc.addEventListener('pointerout', onLeave)
    win.addEventListener('resize', hide)
    return () => {
      clearTimeout(idle)
      cancelAnimationFrame(frame)
      doc.removeEventListener('scroll', onScroll, true)
      doc.removeEventListener('pointermove', onMove)
      doc.removeEventListener('pointerout', onLeave)
      win.removeEventListener('resize', hide)
    }
  })
  onCleanup(() => clearTimeout(idle))

  const y = () => bar()?.axis !== 'x'
  const scrollTo = (b: Bar, pos: number) => {
    if (b.axis === 'y') b.el.scrollTop = pos
    else b.el.scrollLeft = pos
  }
  const onThumbDown = (e: PointerEvent & { currentTarget: HTMLElement }) => {
    const b = bar()
    const s = shape()
    if (!b || !s) return
    e.preventDefault()
    e.stopPropagation()
    const thumb = e.currentTarget
    thumb.setPointerCapture(e.pointerId)
    const along = (p: PointerEvent) => (b.axis === 'y' ? p.clientY : p.clientX)
    const start = along(e)
    const from = b.axis === 'y' ? b.el.scrollTop : b.el.scrollLeft
    const len = b.axis === 'y' ? b.el.clientHeight : b.el.clientWidth
    const full = b.axis === 'y' ? b.el.scrollHeight : b.el.scrollWidth
    const room = b.axis === 'y' ? s.height : s.width
    const per = (full - len) / Math.max(1, room - s.size)
    setDragging(true)
    const move = (m: PointerEvent) => scrollTo(b, from + (along(m) - start) * per)
    const up = () => {
      setDragging(false)
      thumb.removeEventListener('pointermove', move)
      thumb.removeEventListener('pointerup', up)
      thumb.removeEventListener('pointercancel', up)
    }
    thumb.addEventListener('pointermove', move)
    thumb.addEventListener('pointerup', up)
    thumb.addEventListener('pointercancel', up)
  }
  // 溝を押したら、その向きに 1 画面近く送る
  const onTrackDown = (e: PointerEvent) => {
    const b = bar()
    const s = shape()
    if (!b || !s) return
    e.preventDefault()
    const at = b.axis === 'y' ? e.clientY - s.top : e.clientX - s.left
    const len = b.axis === 'y' ? b.el.clientHeight : b.el.clientWidth
    const by = (at < s.at ? -1 : 1) * len * 0.9
    b.el.scrollBy(b.axis === 'y' ? { top: by, behavior: 'smooth' } : { left: by, behavior: 'smooth' })
  }
  // つまみの上でホイールを回したときも、下の要素をスクロールする
  const onWheel = (e: WheelEvent) => {
    const b = bar()
    if (!b) return
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? b.el.clientHeight : 1
    b.el.scrollBy({ left: e.deltaX * k, top: e.deltaY * k })
  }

  return (
    <Portal mount={host().doc.body}>
      <div
        ref={el}
        popover="manual"
        class={styles.root}
        data-axis={y() ? 'y' : 'x'}
        data-shown={(!!shape() && (scrolling() || near() || dragging())) || undefined}
        data-active={near() || dragging() || undefined}
        style={
          shape()
            ? {
                left: `${shape()!.left}px`,
                top: `${shape()!.top}px`,
                width: `${shape()!.width}px`,
                height: `${shape()!.height}px`,
              }
            : undefined
        }
        aria-hidden="true"
        onPointerDown={onTrackDown}
        onWheel={onWheel}
      >
        <div
          class={styles.thumb}
          style={
            shape() &&
            (y()
              ? { top: `${shape()!.at}px`, height: `${shape()!.size}px` }
              : { left: `${shape()!.at}px`, width: `${shape()!.size}px` })
          }
          onPointerDown={onThumbDown}
        />
      </div>
    </Portal>
  )
}
