import {
  type Accessor,
  Show,
  createContext,
  createEffect,
  createSignal,
  onCleanup,
  onFlush,
  useContext,
} from 'solid-js'
import type { JSX } from '@solidjs/web'
import { finished } from './finished'

/** Presence が中の部品に渡すもの。一覧の項目ごとに渡すとき（通知など）は、LeavingProvider で置く */
export interface Leave {
  /** 閉じる動きのために中身を残しているあいだ true */
  leaving: Accessor<boolean>
  /** 外す前に until を待つよう登録する。返す関数で登録を外す */
  wait: (until: () => Promise<unknown>) => () => void
}

const Leaving = createContext<Leave>({ leaving: () => false, wait: () => () => {} })

export const LeavingProvider = Leaving

/**
 * 閉じる動きをする部品（Dialog・Popover・Toast など）が呼ぶ。Presence が外すとき、el の動きが終わるまで残させる。
 * 残しているあいだ true を返すので、閉じる動きはこれを見て始める。
 */
export function useLeave(el: () => Element | undefined): Accessor<boolean> {
  const l = useContext(Leaving)
  onCleanup(
    l.wait(() => {
      const e = el()
      return e ? finished(e) : Promise.resolve()
    }),
  )
  return l.leaving
}

export interface PresenceList<T> {
  /** 出している項目。外れた項目も、閉じる動きのあいだは元の位置に残す。加わった項目は後ろに足す */
  items: Accessor<T[]>
  /** 外れて、閉じる動きのために残しているか */
  leaving: (item: T) => boolean
  /** 項目ごとに LeavingProvider で渡すもの */
  leave: (item: T) => Leave
}

/**
 * source から外れた項目を、中の部品が useLeave で登録した閉じる動きが終わるまで残す。登録がなければすぐに外す。
 * 項目は key で見分け、同じ値の項目は元の位置のまま新しい項目に替える。外れている間に戻った項目は、そのまま残す。
 */
export function createPresence<T>(source: Accessor<readonly T[]>, key: (item: T) => unknown): PresenceList<T> {
  // 書いた値をすぐに読み直せるよう、シグナルとは別に持つ
  let kept: T[] = []
  let left: ReadonlySet<unknown> = new Set()
  const [items, setItems] = createSignal<T[]>(kept)
  const [gone, setGone] = createSignal(left)
  const waits = new Map<unknown, Set<() => Promise<unknown>>>()
  /** 外れた項目ごとの、外すまでの待ち。戻ったり外したりしたら消し、前の待ちが終わっても外さない */
  const turns = new Map<unknown, object>()
  const drop = (k: unknown) => {
    turns.delete(k)
    kept = kept.filter((v) => key(v) !== k)
    left = new Set([...left].filter((x) => x !== k))
    setItems(kept)
    setGone(left)
  }
  const leave = (k: unknown) => {
    const turn = {}
    turns.set(k, turn)
    // 閉じる動きは、中の部品が leaving を見て描き直すときや effect の中で始めるので、この更新を流し終えてから動きを集める
    onFlush(() => {
      if (turns.get(k) !== turn) return
      void Promise.all([...(waits.get(k) ?? [])].map((f) => f())).then(() => {
        if (turns.get(k) === turn) drop(k)
      })
    })
  }
  createEffect(source, (next) => {
    const now = new Map(next.map((v) => [key(v), v]))
    const out = new Set(left)
    for (const k of now.keys()) {
      turns.delete(k)
      out.delete(k)
    }
    for (const v of kept) {
      const k = key(v)
      if (now.has(k) || out.has(k)) continue
      out.add(k)
      leave(k)
    }
    const had = new Set(kept.map(key))
    kept = [...kept.map((v) => (now.has(key(v)) ? now.get(key(v))! : v)), ...next.filter((v) => !had.has(key(v)))]
    left = out
    setItems(kept)
    setGone(left)
  })
  onCleanup(() => turns.clear())
  const leaving = (item: T) => gone().has(key(item))
  return {
    items,
    leaving,
    leave: (item) => ({
      leaving: () => leaving(item),
      wait: (until) => {
        const k = key(item)
        let set = waits.get(k)
        if (!set) waits.set(k, (set = new Set()))
        set.add(until)
        return () => {
          set.delete(until)
          if (!set.size && waits.get(k) === set) waits.delete(k)
        }
      },
    }),
  }
}

type When<T> = T | undefined | null | false

type PresenceProps<T> =
  | { when: When<T>; keyed: true; children: (v: NonNullable<T>) => JSX.Element }
  | { when: When<T>; keyed?: false; children: (v: Accessor<NonNullable<T>>) => JSX.Element }

/**
 * Show と同じく when のあいだ中身を出す。when が外れても、中の部品が useLeave で登録した閉じる動きが終わるまで中身を残す。
 */
export function Presence<T>(props: PresenceProps<T>) {
  const p = createPresence(
    () => (props.when ? [props.when] : []),
    () => 0,
  )
  const kept = () => p.items()[0]
  const leave: Leave = {
    leaving: () => {
      const v = kept()
      return v !== undefined && p.leaving(v)
    },
    wait: (until) => p.leave(kept()).wait(until),
  }
  return (
    <Leaving value={leave}>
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
