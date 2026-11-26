import { Show, createEffect, createSignal, onSettled } from 'solid-js'
import styles from './ImageZoom.module.css'
import { Icon } from '../../ui/Icon/Icon'
import { useFullscreen } from '../PlayerBar/fullscreen'

export interface ImageZoomProps {
  src: string
  name: string
  /** 全画面にする要素。なければ全画面のボタンを出さない */
  fullscreen?: () => HTMLElement | undefined
  class?: string
  /** 読み込めたとき。読めなかったときも呼ぶ */
  onReady?: () => void
  /** WebView のデコーダーで読めなかったとき */
  onUnsupported?: () => void
}

const MAX = 16
const STEP = 1.25

const fitIn = (v: number, size: number, room: number) =>
  size <= room ? (room - size) / 2 : Math.min(0, Math.max(room - size, v))

export function ImageZoom(props: ImageZoomProps) {
  let view!: HTMLDivElement
  const [box, setBox] = createSignal({ w: 0, h: 0 })
  const [natural, setNatural] = createSignal({ w: 0, h: 0 })
  const [zoom, setZoom] = createSignal<number | null>(null)
  const [pos, setPos] = createSignal({ x: 0, y: 0 })
  const [dragging, setDragging] = createSignal(false)
  const fit = () => {
    const n = natural()
    const b = box()
    return n.w && n.h && b.w && b.h ? Math.min(1, b.w / n.w, b.h / n.h) : 1
  }
  const scale = () => zoom() ?? fit()
  const min = () => Math.min(fit(), 1)
  const clamp = (p: { x: number; y: number }, s: number) => {
    const n = natural()
    const b = box()
    return { x: fitIn(p.x, n.w * s, b.w), y: fitIn(p.y, n.h * s, b.h) }
  }
  const shown = () => clamp(pos(), scale())
  const zoomAt = (s: number, cx: number, cy: number) => {
    const next = Math.min(MAX, Math.max(min(), s))
    const now = scale()
    const p = shown()
    setPos(clamp({ x: cx - ((cx - p.x) * next) / now, y: cy - ((cy - p.y) * next) / now }, next))
    // 全体が収まる大きさまで戻したら、置き場所の大きさが変わっても収まり続けるようにする
    setZoom(next <= fit() + 1e-6 ? null : next)
  }
  const zoomCenter = (s: number) => zoomAt(s, box().w / 2, box().h / 2)
  const reset = () => {
    setZoom(null)
    setPos({ x: 0, y: 0 })
  }
  createEffect(() => props.src, reset, { defer: true })
  const { full, toggle: toggleFull } = useFullscreen(() => props.fullscreen?.())
  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    const r = view.getBoundingClientRect()
    zoomAt(scale() * Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top)
  }
  const pannable = () => {
    const n = natural()
    const b = box()
    return n.w * scale() > b.w + 0.5 || n.h * scale() > b.h + 0.5
  }
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || !pannable()) return
    e.preventDefault()
    view.setPointerCapture(e.pointerId)
    setDragging(true)
    const start = { x: e.clientX, y: e.clientY, p: shown() }
    const move = (m: PointerEvent) =>
      setPos(clamp({ x: start.p.x + m.clientX - start.x, y: start.p.y + m.clientY - start.y }, scale()))
    const up = () => {
      setDragging(false)
      view.removeEventListener('pointermove', move)
      view.removeEventListener('pointerup', up)
      view.removeEventListener('pointercancel', up)
    }
    view.addEventListener('pointermove', move)
    view.addEventListener('pointerup', up)
    view.addEventListener('pointercancel', up)
  }
  onSettled(() => {
    const ro = new ResizeObserver(([e]) => {
      if (e) setBox({ w: e.contentRect.width, h: e.contentRect.height })
    })
    ro.observe(view)
    // ホイールで画面ごと動かないよう、passive にしない
    view.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      ro.disconnect()
      view.removeEventListener('wheel', onWheel)
    }
  })
  return (
    <div class={`${styles.root} ${props.class ?? ''}`}>
      <div
        ref={view}
        class={styles.view}
        data-pan={pannable() || undefined}
        data-dragging={dragging() || undefined}
        onPointerDown={onDown}
      >
        <img
          class={styles.img}
          src={props.src}
          alt={props.name}
          draggable="false"
          data-ready={natural().w > 0 || undefined}
          style={{
            width: `${natural().w}px`,
            height: `${natural().h}px`,
            transform: `translate(${shown().x}px, ${shown().y}px) scale(${scale()})`,
          }}
          onLoad={(e) => {
            const img = e.currentTarget
            setNatural({ w: img.naturalWidth, h: img.naturalHeight })
            // 裏で読んでから見せるときに、展開が済んでいない空のフレームを出さない
            void img.decode().then(
              () => props.onReady?.(),
              () => props.onReady?.(),
            )
          }}
          onError={() => {
            props.onUnsupported?.()
            props.onReady?.()
          }}
        />
      </div>
      <div class={styles.bar} role="group" aria-label="表示倍率">
        <button type="button" class={styles.btn} aria-label="縮小" onClick={() => zoomCenter(scale() / STEP)}>
          <Icon name="minus" size={14} />
        </button>
        <span class={styles.pct}>{Math.round(scale() * 100)}%</span>
        <button type="button" class={styles.btn} aria-label="拡大" onClick={() => zoomCenter(scale() * STEP)}>
          <Icon name="plus" size={14} />
        </button>
        <Show when={props.fullscreen}>
          <button
            type="button"
            class={styles.btn}
            aria-label={full() ? '全画面を終了' : '全画面'}
            data-tip={full() ? '全画面を終了' : '全画面'}
            onClick={toggleFull}
          >
            <Icon name={full() ? 'unfullscreen' : 'fullscreen'} size={14} />
          </button>
        </Show>
      </div>
    </div>
  )
}
