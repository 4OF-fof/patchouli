import { For, Show, createMemo, createSignal, onSettled } from 'solid-js'
import type { Item } from '../../model/library'
import { Button } from '../../ui/Button/Button'
import { IconButton } from '../../ui/Button/IconButton'
import { Popover } from '../../ui/Popover/Popover'
import { ariaBool } from '../../ui/aria'
import { type Hop, type Linked, type Near, nearLabel } from './links'
import styles from './RelatedGraph.module.css'

export interface RelatedGraphProps {
  note: Item
  linked: Linked[]
  near: Near[]
  hops: Hop[]
  placeOf: (it: Item) => string
  onOpen: (it: Item) => void
  onAddLink: (it: Item) => void
}

type Kind = 'link' | 'broken' | 'near' | 'hop'

interface Point {
  x: number
  y: number
}

interface Node extends Point {
  key: string
  kind: Kind
  name: string
  sub: string
  it?: Item
  /** 線を引く元 */
  from: Point
}

const W = 640
const H = 380
const C: Point = { x: W / 2, y: H / 2 }
/** 図に出す数。多いと重なって読めないため、一覧より少なくする */
const MAX_LINKS = 12
const MAX_HOPS = 3
const MAX_LABEL = 14
const HOME = { k: 1, x: 0, y: 0 }
const ZOOM_MIN = 0.6
const ZOOM_MAX = 4
/** ホイールの 1 目盛り（deltaY 100）で約 1.2 倍 */
const ZOOM_RATE = 0.0018
/** これだけ動かしたら、点を押したのでなく図を動かしたとみなす */
const DRAG_START = 4

const around = (a: number, rx: number, ry: number): Point => ({ x: C.x + rx * Math.cos(a), y: C.y + ry * Math.sin(a) })
const short = (s: string) => (s.length > MAX_LABEL ? `${s.slice(0, MAX_LABEL - 1)}…` : s)

/** このノートを中心に、リンクを内側、2hop をその外、内容が似ている項目をリンクの間に置く。 */
export function RelatedGraph(props: RelatedGraphProps) {
  const nodes = createMemo(() => {
    const out: Node[] = []
    const links = props.linked.slice(0, MAX_LINKS)
    const step = (2 * Math.PI) / Math.max(links.length, 1)
    for (const [i, l] of links.entries()) {
      const a = -Math.PI / 2 + i * step
      const p = around(a, 150, 110)
      out.push({
        key: l.id,
        ...p,
        kind: l.it ? 'link' : 'broken',
        name: l.name,
        sub: l.it ? `リンク・${props.placeOf(l.it)}` : 'リンク切れ',
        it: l.it,
        from: C,
      })
      const items = props.hops.find((h) => h.via.id === l.id)?.items.slice(0, MAX_HOPS) ?? []
      for (const [k, it] of items.entries()) {
        const b = a + (k - (items.length - 1) / 2) * Math.min(0.3, step / 3)
        out.push({
          key: `${l.id}/${it.id}`,
          ...around(b, 255, 165),
          kind: 'hop',
          name: it.name,
          sub: `間接リンク・${l.name} 経由`,
          it,
          from: p,
        })
      }
    }
    const nearStep = (2 * Math.PI) / Math.max(links.length, props.near.length, 1)
    for (const [j, n] of props.near.entries())
      out.push({
        key: `near/${n.it.id}`,
        ...around(-Math.PI / 2 + (j + 0.5) * nearStep, 215, 140),
        kind: 'near',
        name: n.it.name,
        sub: `AI の提案・類似度：${nearLabel(n.score)}・${props.placeOf(n.it)}`,
        it: n.it,
        from: C,
      })
    return out
  })

  const [picked, setPicked] = createSignal<{ node: Node; el: Element }>()
  const pick = (node: Node, el: Element) => {
    if (dragged) return
    setPicked(picked()?.node.key === node.key ? undefined : { node, el })
  }
  const right = (n: Point) => n.x >= C.x

  // 拡大しても点と文字の大きさは変えず、置く位置の間を広げて、重なった名前を読めるようにする
  const [view, setView] = createSignal(HOME)
  const at = (p: Point): Point => {
    const v = view()
    return { x: p.x * v.k + v.x, y: p.y * v.k + v.y }
  }
  let svg!: SVGSVGElement
  const scaleOf = () => {
    const r = svg.getBoundingClientRect()
    return { r, sx: W / r.width, sy: H / r.height }
  }
  const zoom = (e: WheelEvent) => {
    e.preventDefault()
    setPicked(undefined)
    const { r, sx, sy } = scaleOf()
    const p = { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy }
    const v = view()
    const k = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, v.k * Math.exp(-e.deltaY * ZOOM_RATE)))
    setView({ k, x: p.x - ((p.x - v.x) * k) / v.k, y: p.y - ((p.y - v.y) * k) / v.k })
  }
  let drag: { id: number; x: number; y: number } | undefined
  let dragged = false
  const [grabbing, setGrabbing] = createSignal(false)
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY }
    dragged = false
  }
  const move = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    if (!grabbing()) {
      if (Math.hypot(dx, dy) < DRAG_START) return
      svg.setPointerCapture(e.pointerId)
      setPicked(undefined)
      setGrabbing(true)
    }
    const { sx, sy } = scaleOf()
    const v = view()
    setView({ ...v, x: v.x + dx * sx, y: v.y + dy * sy })
    drag = { ...drag, x: e.clientX, y: e.clientY }
  }
  // 動かしたあとに続く click で、点を選ばない
  const up = () => {
    dragged = grabbing()
    drag = undefined
    setGrabbing(false)
  }
  const moved = () => {
    const v = view()
    return v.k !== HOME.k || v.x !== HOME.x || v.y !== HOME.y
  }
  onSettled(() => {
    svg.addEventListener('wheel', zoom, { passive: false })
    return () => svg.removeEventListener('wheel', zoom)
  })

  return (
    <div class={styles.root}>
      <div class={styles.frame}>
        <svg
          ref={svg}
          class={styles.svg}
          viewBox={`0 0 ${W} ${H}`}
          role="group"
          aria-label="関連の図"
          data-grabbing={grabbing() || undefined}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        >
          <For each={nodes()}>
            {(n) => (
              <line
                class={styles.edge}
                data-kind={n.kind}
                x1={at(n.from).x}
                y1={at(n.from).y}
                x2={at(n).x}
                y2={at(n).y}
              />
            )}
          </For>
          <For each={nodes()}>
            {(n) => (
              <g
                class={styles.node}
                data-kind={n.kind}
                role="button"
                tabindex={0}
                aria-label={`${n.name}（${n.sub}）`}
                aria-expanded={ariaBool(picked()?.node.key === n.key)}
                onClick={(e) => pick(n, e.currentTarget)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' && e.key !== ' ') return
                  e.preventDefault()
                  pick(n, e.currentTarget)
                }}
              >
                <circle class={styles.hit} cx={at(n).x} cy={at(n).y} r={14} />
                <circle class={styles.dot} cx={at(n).x} cy={at(n).y} r={n.kind === 'hop' ? 4.5 : 6} />
                <text
                  class={styles.label}
                  x={at(n).x + (right(n) ? 10 : -10)}
                  y={at(n).y + 4}
                  text-anchor={right(n) ? 'start' : 'end'}
                >
                  {short(n.name)}
                </text>
              </g>
            )}
          </For>
          <circle class={styles.center} cx={at(C).x} cy={at(C).y} r={10} />
          <text class={styles.centerLabel} x={at(C).x} y={at(C).y + 28} text-anchor="middle">
            {short(props.note.name)}
          </text>
        </svg>
        <Show when={moved()}>
          <IconButton class={styles.reset} icon="undo" label="表示を元に戻す" size="sm" onClick={() => setView(HOME)} />
        </Show>
      </div>
      <div class={styles.legend}>
        <span class={styles.key}>
          <span class={styles.swatch} data-kind="link" aria-hidden="true" />
          リンク
        </span>
        <span class={styles.key}>
          <span class={styles.swatch} data-kind="near" aria-hidden="true" />
          AI の提案
        </span>
        <span class={styles.key}>
          <span class={styles.ring} aria-hidden="true" />
          2hop
        </span>
      </div>
      <Popover
        open={!!picked()}
        onClose={() => setPicked(undefined)}
        anchor={picked()?.el}
        side="bottom"
        align="center"
        gap={6}
        role="dialog"
        aria-label={picked()?.node.name ?? ''}
        class={styles.pop}
      >
        <Show when={picked()?.node}>
          {(n) => (
            <>
              <span class={styles.popName}>{n().name}</span>
              <span class={styles.popSub}>{n().sub}</span>
              <Show when={n().it}>
                {(it) => (
                  <div class={styles.popActions}>
                    <Show when={n().kind === 'near'}>
                      <Button
                        size="sm"
                        onClick={() => {
                          props.onAddLink(it())
                          setPicked(undefined)
                        }}
                      >
                        リンクを追加
                      </Button>
                    </Show>
                    <Button size="sm" variant="quiet" onClick={() => props.onOpen(it())}>
                      開く
                    </Button>
                  </div>
                )}
              </Show>
            </>
          )}
        </Show>
      </Popover>
    </div>
  )
}
