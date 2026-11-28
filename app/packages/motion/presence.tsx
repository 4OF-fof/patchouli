import { type Accessor, Show, createContext, createEffect, createSignal, onCleanup, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { leaveMs } from './tokens'

const Leaving = createContext<Accessor<boolean>>(() => false)

/** 閉じる動きのために中身を残しているあいだ true。Dialog・Popover・Toast などは、true になったら閉じる動きをする */
export const useLeaving = () => useContext(Leaving)

/** 一覧の項目ごとに閉じる動きを伝えるとき（通知など）に、Presence を使わずに置く */
export const LeavingProvider = Leaving

export interface PresenceList<T> {
  /** 出している項目。外れた項目も、閉じる動きのあいだは元の位置に残す。加わった項目は後ろに足す */
  items: Accessor<T[]>
  /** 外れて、閉じる動きのために残しているか */
  leaving: (item: T) => boolean
}

/**
 * source から外れた項目を、閉じる動き（`--dur-out`）のあいだ残す。動きを減らす設定では待たない。
 * 項目は key で見分け、同じ値の項目は元の位置のまま新しい項目に替える。外れている間に戻った項目は、そのまま残す。
 */
export function createPresence<T>(source: Accessor<readonly T[]>, key: (item: T) => unknown): PresenceList<T> {
  // 書いた値をすぐに読み直せるよう、シグナルとは別に持つ
  let kept: T[] = []
  let left: ReadonlySet<unknown> = new Set()
  const [items, setItems] = createSignal<T[]>(kept)
  const [gone, setGone] = createSignal(left)
  const timers = new Map<unknown, ReturnType<typeof setTimeout>>()
  const drop = (k: unknown) => {
    timers.delete(k)
    kept = kept.filter((v) => key(v) !== k)
    left = new Set([...left].filter((x) => x !== k))
    setItems(kept)
    setGone(left)
  }
  createEffect(source, (next) => {
    const now = new Map(next.map((v) => [key(v), v]))
    const out = new Set(left)
    for (const k of now.keys()) {
      clearTimeout(timers.get(k))
      timers.delete(k)
      out.delete(k)
    }
    const wait = leaveMs()
    for (const v of kept) {
      const k = key(v)
      if (now.has(k) || out.has(k)) continue
      out.add(k)
      timers.set(
        k,
        setTimeout(() => drop(k), wait),
      )
    }
    const had = new Set(kept.map(key))
    kept = [...kept.map((v) => (now.has(key(v)) ? now.get(key(v))! : v)), ...next.filter((v) => !had.has(key(v)))]
    left = out
    setItems(kept)
    setGone(left)
  })
  onCleanup(() => {
    for (const t of timers.values()) clearTimeout(t)
  })
  return { items, leaving: (item) => gone().has(key(item)) }
}

type When<T> = T | undefined | null | false

type PresenceProps<T> =
  | { when: When<T>; keyed: true; children: (v: NonNullable<T>) => JSX.Element }
  | { when: When<T>; keyed?: false; children: (v: Accessor<NonNullable<T>>) => JSX.Element }

/**
 * Show と同じく when のあいだ中身を出す。when が外れても、閉じる動き（`--dur-out`）が終わるまで中身を残す。
 * 残しているあいだ、中の部品には useLeaving で閉じたことを伝える。
 */
export function Presence<T>(props: PresenceProps<T>) {
  const p = createPresence(
    () => (props.when ? [props.when] : []),
    () => 0,
  )
  const kept = () => p.items()[0]
  const leaving = () => {
    const v = kept()
    return v !== undefined && p.leaving(v)
  }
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
