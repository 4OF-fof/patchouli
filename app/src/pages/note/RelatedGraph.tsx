import { For, Show, createMemo, createSignal } from 'solid-js'
import type { Item } from '../../model/library'
import { Button } from '../../ui/Button/Button'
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
          sub: `2hop・${l.name} 経由`,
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
    setPicked(picked()?.node.key === node.key ? undefined : { node, el })
  }
  const right = (n: Point) => n.x >= C.x

  return (
    <div class={styles.root}>
      <div class={styles.frame}>
        <svg class={styles.svg} viewBox={`0 0 ${W} ${H}`} role="group" aria-label="関連の図">
          <For each={nodes()}>
            {(n) => <line class={styles.edge} data-kind={n.kind} x1={n.from.x} y1={n.from.y} x2={n.x} y2={n.y} />}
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
                <circle class={styles.hit} cx={n.x} cy={n.y} r={14} />
                <circle class={styles.dot} cx={n.x} cy={n.y} r={n.kind === 'hop' ? 4.5 : 6} />
                <text
                  class={styles.label}
                  x={n.x + (right(n) ? 10 : -10)}
                  y={n.y + 4}
                  text-anchor={right(n) ? 'start' : 'end'}
                >
                  {short(n.name)}
                </text>
              </g>
            )}
          </For>
          <circle class={styles.center} cx={C.x} cy={C.y} r={10} />
          <text class={styles.centerLabel} x={C.x} y={C.y + 28} text-anchor="middle">
            {short(props.note.name)}
          </text>
        </svg>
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
