import { createMemo, createSignal, latest } from 'solid-js'
import type { Library } from '../../model/library'
import {
  type Candidate,
  type Chip,
  type Found,
  type SearchFn,
  candidates,
  chipOf,
  markTerms,
  parseQuery,
  rankHits,
} from '../../model/search'

/** key が変わったときに読み直す。key がないあいだは、前に読んだものを残す。 */
export function loadOn<K, T>(key: () => K | false | null | undefined, load: (k: K) => Promise<T>) {
  const k = createMemo(key)
  return createMemo<T | undefined>((prev) => {
    const v = k()
    return v ? load(v) : prev
  })
}

/** 読み終えていなければ undefined。ハンドラーから読むときに使う。 */
export const peek = <T>(r: () => T) => {
  try {
    return latest(r)
  } catch {
    return undefined
  }
}

export interface ItemQueryOpts {
  lib: () => Library
  search?: SearchFn
  /** 最近開いた項目の ID。点数が同じものの並びに使う */
  recent?: () => string[] | undefined
  /** false のあいだは項目を探さない */
  active: () => boolean
  /** 開いたときの入力 */
  initial?: string
}

/** 項目の検索。書いた言葉・確定した絞り込み・打っている途中の「#」「@」「.」「-」の候補を持つ。 */
export function createItemQuery(o: ItemQueryOpts) {
  // 「>」などを取り除いて同じ値に戻したときも、入力欄を書き直す
  const [query, setQuery] = createSignal(o.initial ?? '', { equals: false })
  const [chips, setChips] = createSignal<Chip[]>([])
  const parsed = createMemo(() => parseQuery(query()))
  const filters = () => chips().map((c) => c.filter)
  const terms = () => markTerms(parsed())
  const asking = () => o.active() && !!(query().trim() || chips().length)
  const hits = loadOn(
    () => asking() && { q: query(), chips: filters() },
    async (k) => (await o.search?.(k.q, k.chips).catch(() => [])) ?? [],
  )
  const found = createMemo((): Found[] => (asking() ? rankHits(o.lib(), latest(hits) ?? [], o.recent?.()) : []))
  // 「-」の語の候補に出す、その語を含む項目の数
  const containing = loadOn(
    () => {
      const t = parsed().typing
      return o.active() && t?.kind === 'not' && t.text ? `"${t.raw}"` : undefined
    },
    async (q) => (await o.search?.(q, []).catch(() => []))?.length ?? 0,
  )
  const typed = (): Candidate[] => {
    const t = parsed().typing
    return t ? candidates(o.lib(), t, filters(), latest(containing) ?? 0) : []
  }
  /** 打っている途中の語を、絞り込みにする */
  const commit = (c: Candidate) => {
    setChips([...chips(), chipOf(c)])
    const at = parsed().typing?.at
    setQuery(at === undefined ? query() : query().slice(0, at))
  }
  const removeChip = (i: number) => setChips(chips().filter((_, j) => j !== i))
  const reset = () => {
    setQuery('')
    setChips([])
  }
  return { query, setQuery, chips, setChips, removeChip, parsed, filters, terms, found, typed, commit, reset }
}

export type ItemQuery = ReturnType<typeof createItemQuery>
