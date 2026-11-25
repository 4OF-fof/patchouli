import { type Accessor, Show, createContext, createEffect, createSignal, onCleanup, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { delayOf } from '../tokens'

const Leaving = createContext<Accessor<boolean>>(() => false)

/** 閉じる動きのために中身を残しているあいだ true。Dialog・Popover・Palette・Toast などは、true になったら閉じる動きをする */
export const useLeaving = () => useContext(Leaving)

/** 一覧の項目ごとに閉じる動きを伝えるとき（通知など）に、Presence を使わずに置く */
export const LeavingProvider = Leaving

type When<T> = T | undefined | null | false

type PresenceProps<T> =
  | { when: When<T>; keyed: true; children: (v: NonNullable<T>) => JSX.Element }
  | { when: When<T>; keyed?: false; children: (v: Accessor<NonNullable<T>>) => JSX.Element }

/**
 * Show と同じく when のあいだ中身を出す。when が外れても、閉じる動き（`--dur-out`）が終わるまで中身を残す。
 * 残しているあいだ、中の部品には useLeaving で閉じたことを伝える。
 */
export function Presence<T>(props: PresenceProps<T>) {
  const [kept, setKept] = createSignal<When<T>>()
  const [leaving, setLeaving] = createSignal(false)
  let shown = false
  let timer: ReturnType<typeof setTimeout> | undefined
  createEffect(
    () => props.when,
    (v) => {
      clearTimeout(timer)
      if (v) {
        shown = true
        setKept(() => v)
        setLeaving(false)
        return
      }
      if (!shown) return
      setLeaving(true)
      timer = setTimeout(
        () => {
          shown = false
          setKept(undefined)
          setLeaving(false)
        },
        delayOf(document.documentElement, '--dur-out'),
      )
    },
  )
  onCleanup(() => clearTimeout(timer))
  return (
    <Leaving value={leaving}>
      {props.keyed ? (
        <Show when={kept()} keyed>
          {(v) => (props.keyed ? props.children(v) : undefined)}
        </Show>
      ) : (
        <Show when={kept()}>{(v) => (props.keyed ? undefined : props.children(v))}</Show>
      )}
    </Leaving>
  )
}
