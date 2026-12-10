import { createEffect, onCleanup } from 'solid-js'
import { useShown } from '@patchouli/ui'
import type { OwnApi } from '../../../plugins/sdk'
import { useSound } from '../../shell/sound'

type Placed = Pick<OwnApi, 'setPlaying' | 'shown' | 'onShownChange'>

/** 描いたもの 1 回分のリスナーの解除。 */
interface Scope {
  offs: Set<() => void>
  closed: boolean
}

type Fn = (...args: unknown[]) => unknown

const plain = (v: unknown): v is object =>
  typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype
const isFn = (v: unknown): v is Fn => typeof v === 'function'

/** f が返した解除の関数を s に預ける。s を閉じたあとに登録したものは、すぐに解除する。 */
const held =
  (f: Fn, self: object, s: Scope) =>
  (...args: unknown[]) => {
    const r = Reflect.apply(f, self, args)
    if (typeof r !== 'function') return r
    if (s.closed) {
      r()
      return () => {}
    }
    const off = () => {
      if (s.offs.delete(off)) r()
    }
    s.offs.add(off)
    return off
  }

/** api と、その中のオブジェクト（jobs・models など）の関数が返す解除の関数を s に預ける。swap のキーは差し替える。 */
function owned<A extends object>(api: A, s: Scope, made: WeakMap<object, unknown>, swap?: object): A {
  return new Proxy(api, {
    get: (o, k) => {
      const d = Object.getOwnPropertyDescriptor(o, k)
      // 書き換えられないプロパティは、Proxy の決まりでそのまま返す
      if (d && !d.configurable && !d.writable) return Reflect.get(o, k)
      const v: unknown = swap && Object.hasOwn(swap, k) ? Reflect.get(swap, k) : Reflect.get(o, k)
      if (!isFn(v) && !plain(v)) return v
      let w = made.get(v)
      if (!w) {
        w = isFn(v) ? held(v, o, s) : owned(v, s, made)
        made.set(v, w)
      }
      return w
    },
  })
}

/**
 * スクリプトに渡す API を、描いた所のものにする関数（place）と、描いたものを片付けるときに呼ぶ release を返す。
 * - 描いた画面を置いたタブで決まるもの（音・見えているか）を、そのタブのものに差し替える。API はほかの画面でも作るので、描く所で差し替える。
 * - リスナーの登録（解除の関数を返す呼び出し）は release でまとめて解除する。プラグインが解除しなくても、片付けた画面のコードは呼ばれない。
 */
export function usePlaced() {
  const shown = useShown()
  const subs = new Set<(shown: boolean) => void>()
  createEffect(
    shown,
    (on) => {
      for (const fn of subs) fn(on)
    },
    { defer: true },
  )
  const placed: Placed = {
    setPlaying: useSound(),
    shown,
    onShownChange: (fn) => {
      subs.add(fn)
      return () => subs.delete(fn)
    },
  }
  let scope: Scope = { offs: new Set(), closed: false }
  const release = () => {
    const s = scope
    scope = { offs: new Set(), closed: false }
    s.closed = true
    for (const off of s.offs) off()
  }
  onCleanup(release)
  return {
    place: <A extends object>(api: A): A => owned(api, scope, new WeakMap(), placed),
    release,
  }
}
