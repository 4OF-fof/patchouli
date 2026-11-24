import { createMemo, createSignal } from 'solid-js'

/** 選んでいる項目。画面をまたいで 1 つだけ持ち、画面を移ると外す。 */
export interface Selection {
  ids: () => string[]
  has: (id: string) => boolean
  set: (ids: string[]) => void
  clear: () => void
  toggle: (id: string) => void
  /** 前に押した項目から id までを、order の並びで足す。 */
  extend: (id: string, order: string[]) => void
  /** Delete キーを押したとき。 */
  onDelete?: (ids: string[]) => void
}

export function createSelection(onDelete?: (ids: string[]) => void): Selection {
  const [ids, setIds] = createSignal<string[]>([])
  const picked = createMemo(() => new Set(ids()))
  let anchor: string | undefined
  return {
    ids,
    has: (id) => picked().has(id),
    set: (next) => {
      setIds(next)
      anchor = next.at(-1)
    },
    clear: () => {
      setIds([])
      anchor = undefined
    },
    toggle: (id) => {
      setIds(ids().includes(id) ? ids().filter((x) => x !== id) : [...ids(), id])
      anchor = id
    },
    extend: (id, order) => {
      const a = order.indexOf(anchor ?? id)
      const b = order.indexOf(id)
      if (b < 0) return
      const [from, to] = a < 0 ? [b, b] : a < b ? [a, b] : [b, a]
      setIds([...new Set([...ids(), ...order.slice(from, to + 1)])])
    },
    onDelete,
  }
}
