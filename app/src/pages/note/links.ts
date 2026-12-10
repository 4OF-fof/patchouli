import { type Item, type Library, refLabelsOf } from '../../model/library'

/** in はほかのノートからのリンク、out はこのノートからのリンク */
export type Dir = 'in' | 'out' | 'both'

export interface Linked {
  id: string
  /** リンク切れのときは undefined */
  it?: Item
  name: string
  dir: Dir
}

export interface Hop {
  via: Item
  items: Item[]
}

/** 内容が似ている項目。score は ContentSearch の near の点数 */
export interface Near {
  it: Item
  score: number
}

/** このノートとリンクでつながる項目。本文からのリンクを本文に書いた順に並べ、そのあとにほかのノートからのリンクを並べる */
export function linkedOf(lib: Library, note: Item, body: string): Linked[] {
  const back = lib.backOf(note)
  const into = new Set(back.map((n) => n.id))
  const out: Linked[] = [...refLabelsOf(body)]
    .filter(([id]) => id !== note.id)
    .map(([id, label]) => {
      const it = lib.byId.get(id)
      return { id, it, name: it?.name ?? label, dir: into.has(id) ? 'both' : 'out' }
    })
  const seen = new Set(out.map((l) => l.id))
  for (const n of back) if (!seen.has(n.id)) out.push({ id: n.id, it: n, name: n.name, dir: 'in' })
  return out
}

/** リンクした項目の先にある項目。このノートと直接つながる項目は除き、1 つの項目は最初に見つけた経由先にだけ出す */
export function hopsOf(lib: Library, note: Item, linked: Linked[]): Hop[] {
  const seen = new Set([note.id, ...linked.map((l) => l.id)])
  const out: Hop[] = []
  for (const l of linked) {
    const via = l.it
    if (!via) continue
    const next = [...(via.note ? (via.links ?? []).flatMap((id) => lib.byId.get(id) ?? []) : []), ...lib.backOf(via)]
    const items: Item[] = []
    for (const x of next) {
      if (seen.has(x.id)) continue
      seen.add(x.id)
      items.push(x)
    }
    if (items.length) out.push({ via, items })
  }
  return out
}

/** 近さの点数（標準偏差いくつ分か）を言葉にする */
export const nearLabel = (score: number) => (score >= 3 ? '高' : '中')
