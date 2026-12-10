import { type Frames, type Motion, type Value, animate } from './animate'
import { timing, token } from './tokens'

/**
 * 出し入れの形。最前面の層（dialog・popover）に出すものは CSS の型（layer）で、それ以外はこれで出し入れする。
 * - `rise`・`drop`：その場で `--rise` だけずらして出す。rise は下から、drop は上から。閉じるときは同じ側へ半分だけずらす
 * - `edge-*`：置いた枠（offsetParent）のその端の外から入れ、閉じるときは同じ端の外へ出す
 * - `expand`：transform-origin の位置から広げ、閉じるときはそこへ縮める
 * - `fade`：フェードだけ
 */
export type Way = 'rise' | 'drop' | 'edge-top' | 'edge-bottom' | 'edge-left' | 'edge-right' | 'expand' | 'fade'

type Pose = Record<string, Value>

/** 出しているときの姿 */
const SHOWN: Pose = { opacity: 1, translate: '0 0', scale: 1 }

const riseOf = (el: Element) => Number.parseFloat(token(el, '--rise')) || 0

/** 別のウィンドウの要素もあるので instanceof では見ない */
const boxed = (el: Element | null | undefined): el is HTMLElement => !!el && 'offsetTop' in el
const styled = (el: Element): el is HTMLElement | SVGElement => 'style' in el

/** 置いた枠の中での位置と大きさ。動かしている途中でも、ずらす前の位置で測る */
const place = (el: Element) => {
  const e = boxed(el) ? el : undefined
  const p = boxed(e?.offsetParent) ? e.offsetParent : undefined
  const view = el.ownerDocument.defaultView
  return {
    x: e?.offsetLeft ?? 0,
    y: e?.offsetTop ?? 0,
    w: e?.offsetWidth ?? 0,
    h: e?.offsetHeight ?? 0,
    pw: p?.clientWidth ?? view?.innerWidth ?? 0,
    ph: p?.clientHeight ?? view?.innerHeight ?? 0,
  }
}

const edge = (to: (p: ReturnType<typeof place>) => string) => (el: Element) => ({
  opacity: 0,
  translate: to(place(el)),
})

/** 隠した姿。out は閉じるときの姿 */
const HIDDEN: Record<Way, (el: Element, out: boolean) => Pose> = {
  rise: (el, out) => ({ opacity: 0, translate: `0 ${riseOf(el) * (out ? 0.5 : 1)}px` }),
  drop: (el, out) => ({ opacity: 0, translate: `0 ${riseOf(el) * (out ? -0.5 : -1)}px` }),
  'edge-top': edge((p) => `0 ${-(p.y + p.h)}px`),
  'edge-bottom': edge((p) => `0 ${p.ph - p.y}px`),
  'edge-left': edge((p) => `${-(p.x + p.w)}px 0`),
  'edge-right': edge((p) => `${p.pw - p.x}px 0`),
  expand: () => ({ opacity: 0, scale: 0.4 }),
  fade: () => ({ opacity: 0 }),
}

/** いまの姿。出し入れの途中で逆へ向かうとき、その姿から続ける */
const now = (el: Element, keys: string[]): Pose => {
  const s = el.ownerDocument.defaultView?.getComputedStyle(el)
  return Object.fromEntries(keys.map((k) => [k, s?.getPropertyValue(k) || SHOWN[k]]))
}

const runs = new WeakMap<Element, Motion>()

const play = (el: Element, from: Pose, to: Pose, dur: '--dur' | '--dur-out') => {
  const frames: Frames = Object.fromEntries(Object.keys(to).map((k) => [k, [from[k], to[k]] as const]))
  const m = animate(el, frames, timing(el, dur))
  runs.set(el, m)
  void m.finished.then(() => runs.get(el) === m && runs.delete(el))
  return m
}

/**
 * el を way の形で出す。長さは `--dur`。閉じる途中に呼んだときはその姿から戻す。
 * 隠していた要素を見せ直したときに繰り返さないよう、CSS でなく Web Animations で動かす。
 */
export function enter(el: Element | undefined, way: Way): void {
  if (!el) return
  const hidden = HIDDEN[way](el, false)
  const keys = Object.keys(hidden)
  play(el, runs.has(el) ? now(el, keys) : hidden, Object.fromEntries(keys.map((k) => [k, SHOWN[k]])), '--dur')
  if (styled(el)) el.style.removeProperty('visibility')
}

/**
 * el を way の形で閉じる。長さは `--dur-out`。閉じ終えたら、外すか enter で出し直すまで隠したままにする。
 * Presence の中では、useLeave が知らせる leaving を見て呼ぶ。
 */
export function leave(el: Element | undefined, way: Way): void {
  if (!el) return
  const to = HIDDEN[way](el, true)
  // finished の then は終わりの姿を戻す前に呼ばれるので、戻った姿が 1 フレームも見えない
  void play(el, now(el, Object.keys(to)), to, '--dur-out').finished.then((done) => {
    if (done && styled(el)) el.style.setProperty('visibility', 'hidden')
  })
}
