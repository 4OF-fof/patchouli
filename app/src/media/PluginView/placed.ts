import { createEffect, onCleanup } from 'solid-js'
import { useTabShown } from '@patchouli/frame'
import type { OwnApi } from '../../../plugins/sdk'
import { useSound } from '../../shell/sound'

type Placed = Pick<OwnApi, 'setPlaying' | 'shown' | 'onShownChange'>

/**
 * スクリプトに渡す API のうち、描いた画面を置いたタブで決まるもの（音・見えているか）を、そのタブのものに差し替える関数を返す。
 * API はほかの画面でも作るので、描く所で差し替える。
 */
export function usePlaced() {
  const shown = useTabShown()
  const subs = new Set<(shown: boolean) => void>()
  createEffect(
    shown,
    (on) => {
      for (const fn of subs) fn(on)
    },
    { defer: true },
  )
  onCleanup(() => subs.clear())
  const placed: Placed = {
    setPlaying: useSound(),
    shown,
    onShownChange: (fn) => {
      subs.add(fn)
      return () => subs.delete(fn)
    },
  }
  const own = (k: string | symbol): k is keyof Placed => Object.hasOwn(placed, k)
  return <A extends object>(api: A): A => new Proxy(api, { get: (o, k) => (own(k) ? placed[k] : Reflect.get(o, k)) })
}
