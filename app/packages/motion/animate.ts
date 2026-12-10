import { type WAAPIAnimation, waapi } from 'animejs/waapi'
import { reduced } from './reduced'
import type { Timing } from './tokens'

export type Value = string | number

/** プロパティごとの始めと終わりの値。プロパティ名は Web Animations と同じく camelCase で書く。 */
export type Frames = Record<string, readonly [Value, Value]>

export interface AnimateOptions extends Timing {
  /** 動きの種類の名前。stopAll で同じ種類の動きをまとめて止めるときに使う */
  tag?: string
}

export interface Motion {
  /** 動き始めてからの時間（ms）。ほかの動きと時刻を合わせるときに読み書きする */
  currentTime: number
  /** 最後まで動いたら true、途中で止めたら false で解決する */
  readonly finished: Promise<boolean>
  /** 止めて、動かす前の姿に戻す */
  stop(): void
}

const live = new Set<Run>()
const runsOf = new WeakMap<Element, Set<Run>>()

/** style を持つ要素か。別のウィンドウの要素もあるので instanceof では見ない */
const styled = (el: Element): el is HTMLElement | SVGElement => 'style' in el

const noop = () => {}

let sweeping = false
/** 閉じたウィンドウの動きは finish が届かず、要素ごと残り続けるので、次に何かを動かすときに止める。 */
const sweep = () => {
  if (sweeping) return
  sweeping = true
  queueMicrotask(() => {
    sweeping = false
    for (const r of live) if (!r.el.ownerDocument.defaultView) r.stop()
  })
}

/**
 * anime.js の Web Animations 版で動かす。終わったら動かす前のインラインのスタイルに戻し、終わりの姿は CSS に任せる（Web Animations の fill: none と同じ）。
 * 戻すのは finished の then で呼んだ処理のあとなので、そこまでは終わりの姿が残る。終わりの姿のまま要素を外すときや、続けて測るときはそこで行う。
 */
class Run implements Motion {
  readonly el: Element
  readonly props: readonly string[]
  readonly tag: string | undefined
  readonly finished: Promise<boolean>
  private resolve!: (done: boolean) => void
  private readonly a: WAAPIAnimation | undefined
  private over = false
  private gone = false

  constructor(el: Element, frames: Frames, options: AnimateOptions) {
    const props = Object.keys(frames)
    this.el = el
    this.props = props
    this.tag = options.tag
    this.finished = new Promise((r) => (this.resolve = r))
    // 同じプロパティを動かしている動きは先に止める。anime.js に置き換えさせると、前の動きの finished が解決しない
    for (const r of runsOf.get(el) ?? []) if (r.props.some((p) => props.includes(p))) r.stop()
    let set = runsOf.get(el)
    if (!set) runsOf.set(el, (set = new Set()))
    set.add(this)
    live.add(this)
    sweep()
    this.a = reduced(el)
      ? undefined
      : waapi.animate(styled(el) ? el : [], {
          ...frames,
          duration: options.duration,
          ease: options.easing,
          persist: true,
        })
    // anime.js は止めた動きの値を commitStyles でインラインに書くが、ここでは止めたら戻すので書かせない。
    // 書くたびにスタイルを計算し直すので、多くの要素を一度に止めると重い。次のフレームに届く cancel イベントが、戻したあとの姿を書き換えることもある
    for (const a of this.a?.animations ?? []) a.commitStyles = noop
    const control = this.a?.controlAnimation
    if (control) control.addEventListener('finish', () => this.complete(), { once: true })
    else queueMicrotask(() => this.complete())
  }

  get currentTime() {
    return this.a?.currentTime ?? 0
  }

  set currentTime(t: number) {
    if (this.a) this.a.currentTime = t
  }

  stop() {
    this.settle(false)
    this.revert()
  }

  private complete() {
    this.settle(true)
    queueMicrotask(() => this.revert())
  }

  private settle(done: boolean) {
    if (this.over) return
    this.over = true
    this.resolve(done)
  }

  private revert() {
    if (this.gone) return
    this.gone = true
    live.delete(this)
    runsOf.get(this.el)?.delete(this)
    this.a?.revert()
  }
}

/**
 * el を frames の始めの値から終わりの値まで動かす。同じ el の同じプロパティを動かしている動きは止める。
 * 動きを減らす設定では動かさず、すぐに終える（finished は true で解決する）。
 */
export function animate(el: Element, frames: Frames, options: AnimateOptions): Motion {
  return new Run(el, frames, options)
}

/** root（subtree なら root の中の要素も）で動いている、tag の種類の動きを止める。 */
export function stopAll(root: Element, tag: string, subtree = false) {
  const runs = subtree ? [...live].filter((r) => root.contains(r.el)) : [...(runsOf.get(root) ?? [])]
  for (const r of runs) if (r.tag === tag) r.stop()
}

/** frames の始めと終わりを入れ替える。 */
export function reverse(frames: Frames): Frames {
  return Object.fromEntries(Object.entries(frames).map(([k, [a, b]]) => [k, [b, a] as const]))
}
