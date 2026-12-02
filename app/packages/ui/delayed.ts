import { type Accessor, createEffect, createSignal, onCleanup } from 'solid-js'
import { msOf } from '@patchouli/motion'
import { useHost } from './host'

/**
 * flag が wait のあいだ続けて true だったときだけ true を返す。すぐ終わる待ちで、待っていることの表示をちらつかせないために使う。
 * wait は ms か、置いた所の窓で読む時間のトークン（`--delay-busy` など）。
 */
export function useDelayed(flag: Accessor<boolean>, wait: number | `--${string}`): Accessor<boolean> {
  const host = useHost()
  const [late, setLate] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(timer)
    timer = undefined
  }
  createEffect(flag, (on) => {
    if (!on) {
      stop()
      setLate(false)
      return
    }
    // 待ちが続くあいだも呼び直されることがあるので、最初に true になったときから数える
    timer ??= setTimeout(() => setLate(true), typeof wait === 'number' ? wait : msOf(host().doc.documentElement, wait))
  })
  onCleanup(stop)
  return () => flag() && late()
}
