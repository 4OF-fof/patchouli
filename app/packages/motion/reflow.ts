/**
 * 列の開け閉めで横の幅が変わるあいだの一覧の動き。毎フレーム並べ直すと、段の分かれ目で要素が飛んでがたつく。
 * そこで一覧は開け閉めのあとの幅で 1 回だけ並べ直し、要素は前の位置から新しい位置へ動かす（FLIP）。
 * 一覧の枠に data-reflow を付ける。要素は枠の直下の要素どうしを対応させる。
 * 並べ直すと要素を作り直す一覧と、幅を JS で決める一覧は、onReflow で要素の対応と止めた幅の受け取り方を登録する。
 */

import type { Motion } from './animate'
import { type Keyed, flip, measure } from './flip'
import type { Timing } from './tokens'

export interface ReflowTarget {
  /** 一覧の幅を止めたとき（width）と、戻したとき（undefined）に呼ぶ */
  lock?: (width: number | undefined) => void
  /** 前後で対応させる要素と、それを見分ける値。省くと枠の直下の要素どうしを対応させる */
  items?: () => Keyed<unknown>
}

const targets = new WeakMap<Element, ReflowTarget>()

/** data-reflow を付けた一覧の枠について、要素の対応と止めた幅の受け取り方を登録する。 */
export function onReflow(root: Element, target: ReflowTarget) {
  targets.set(root, target)
}

const itemsOf = (root: HTMLElement): Keyed<unknown> =>
  targets.get(root)?.items?.() ?? [...root.children].map((el) => [el, el] as const)

export interface Reflow {
  /** 開け閉めのあとの姿にしたところで呼ぶ。一覧の幅を測る */
  measure(): void
  /** 一覧を測った幅で止めて並べ直し、要素を前の位置から動かす。clock と同じ時刻から動かす */
  play(timing: Timing, clock: Motion): void
  /** 止めた幅を戻す */
  end(): void
}

/** scope の中の見えている一覧について、要素のいまの位置を覚える。前の動きが残っていれば、その途中の位置から動かす。 */
export function reflow(scope: Element[]): Reflow {
  const lists = scope
    .flatMap((s) =>
      [...(s.matches('[data-reflow]') ? [s] : []), ...s.querySelectorAll('[data-reflow]')].map((root) => ({ s, root })),
    )
    .filter(
      (x): x is { s: Element; root: HTMLElement } =>
        'offsetWidth' in x.root && x.root.checkVisibility({ visibilityProperty: true }),
    )
    // 位置は横の page からの位置で覚える。page は列に押されて動くので、その分は page と一緒に動かす。
    // 上の一覧が並び直して高さが変わり、押し下げられた分は、要素を動かして詰める
    .map(({ s, root }) => ({ s, root, before: measure(itemsOf(root), s), width: 0, saved: '', locked: false }))
  let frame = 0
  // 別のウィンドウに出したタブでは、その窓のフレームで動かす
  const win = scope[0]?.ownerDocument.defaultView ?? window
  return {
    measure() {
      for (const l of lists) l.width = l.root.offsetWidth
    },
    play(timing, clock) {
      for (const l of lists) {
        l.locked = true
        l.saved = l.root.style.width
        l.root.style.width = `${l.width}px`
        targets.get(l.root)?.lock?.(l.width)
      }
      // JS で幅を決める一覧が描き直してから、描く前のフレームで測る
      frame = win.requestAnimationFrame(() => {
        frame = 0
        for (const l of lists) flip(itemsOf(l.root), l.s, l.before, { ...timing, appear: { opacity: [0, 1] }, clock })
      })
    },
    end() {
      win.cancelAnimationFrame(frame)
      for (const l of lists) {
        if (!l.locked) continue
        l.locked = false
        l.root.style.width = l.saved
        targets.get(l.root)?.lock?.(undefined)
      }
    },
  }
}
