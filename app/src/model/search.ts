import { type Item, type Library, type Place, newerFirst } from './library'

// 濁点などの結合文字と半角の濁点・半濁点は、前の文字とまとめてそろえる
const UNIT = /.[\p{M}ﾞﾟ]*/gsu

const KATAKANA = /[ァ-ヶヽヾ]/g
const ASCII = /^[\0-\x7f]*$/

// 本文をまとめて fold すると、同じ文字の NFKC を何万回も作るので、文字ごとの結果を覚えておく
const units = new Map<string, string>()
const foldUnit = (u: string) => {
  let f = units.get(u)
  if (f === undefined) {
    f = u
      .normalize('NFKC')
      .toLowerCase()
      .replace(KATAKANA, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    if (units.size > 20000) units.clear()
    units.set(u, f)
  }
  return f
}

/** 検索のために表記をそろえる。NFKC にし、小文字にし、カタカナをひらがなにする */
export const fold = (s: string) => (ASCII.test(s) ? s.toLowerCase() : s.replace(UNIT, foldUnit))

/** fold した文字列と、その 1 文字ずつが元の文字列のどこからどこまでにあたるか */
export function foldMap(s: string): { text: string; from: number[]; to: number[] } {
  let text = ''
  const from: number[] = []
  const to: number[] = []
  for (const m of s.matchAll(UNIT)) {
    const f = fold(m[0])
    for (let k = 0; k < f.length; k++) {
      from.push(m.index)
      to.push(m.index + m[0].length)
    }
    text += f
  }
  return { text, from, to }
}

const SEP = /[\s_\-./・()[\]（）「」『』、。,:：|]/

/** t が f のどこにあるかで決める一致の強さ。完全 3・前方 2・語の先頭 1.5・部分 1・なし 0 */
export function strength(f: string, t: string): number {
  if (!t) return 1
  let i = f.indexOf(t)
  if (i < 0) return 0
  if (f.length === t.length) return 3
  if (i === 0) return 2
  for (; i >= 0; i = f.indexOf(t, i + 1)) if (SEP.test(f[i - 1] ?? '')) return 1.5
  return 1
}

export type FilterKind = 'tag' | 'place' | 'ext' | 'not'

/** 確定した絞り込み。place は、プロジェクトかグループ。not の text は fold したもの */
export type Filter =
  | { kind: 'tag'; tag: string }
  | { kind: 'place'; place: Place }
  | { kind: 'ext'; ext: string }
  | { kind: 'not'; text: string }

export interface Chip {
  filter: Filter
  label: string
}

const KIND: Record<string, FilterKind> = { '#': 'tag', '@': 'place', '.': 'ext', '-': 'not' }

/** 「#」「@」「.」「-」の語。text は fold したもの、raw は書いたまま、at は入力の中で記号のある位置 */
export interface Loose {
  kind: FilterKind
  text: string
  raw: string
  at: number
}

export interface Query {
  /** fold した言葉。「"…"」で囲んだものは、空白を含めて 1 つ */
  terms: string[]
  /** 書いたままの「#」「@」「.」「-」の語。部分一致で絞る（「-」は除く） */
  loose: Loose[]
  /** 打っている途中の「#」「@」「.」「-」の語。入力の最後にあって、後ろに空白がないもの */
  typing?: Loose
}

const TOKEN = /(\S?)"([^"]*)("?)|\S+/g

export function parseQuery(q: string): Query {
  const src = q.replace(/[“”„＂]/g, '"')
  const out: Query = { terms: [], loose: [] }
  let last: { loose?: Loose; end: number; open: boolean } | undefined
  for (const m of src.matchAll(TOKEN)) {
    const quoted = m[2] !== undefined
    const head = quoted ? (m[1] ?? '') : m[0].slice(0, 1)
    const kind = KIND[fold(head)]
    if (quoted && head && !kind) {
      out.terms.push(fold(head))
      last = { end: m.index + m[0].length, open: false }
    }
    const raw = quoted ? (m[2] ?? '') : kind ? m[0].slice(1) : m[0]
    const loose = kind ? { kind, text: fold(raw), raw, at: m.index } : undefined
    if (loose) out.loose.push(loose)
    else if (raw.trim()) out.terms.push(fold(raw))
    last = { loose, end: m.index + m[0].length, open: quoted && !m[3] }
  }
  if (last?.loose && (last.open || last.end === src.length)) out.typing = last.loose
  return out
}

/** 結果の中で印を付ける言葉 */
export const markTerms = (q: Query) =>
  [...q.terms, ...q.loose.filter((l) => l.kind !== 'not').map((l) => l.text)].filter(Boolean)

/** 当たった範囲。元の文字列の UTF-16 の位置 */
export type Range = [number, number]

/** 当たった項目。src-tauri/core/src/search/mod.rs の Hit と合わせる */
export interface Hit {
  id: string
  score: number
  /** 所属の名前。プロジェクトとグループの名前を「 / 」でつないだもの */
  place?: string
  /** 所属とタグからは分からない当たり（別名・メモ・本文） */
  why?: string
  marks: { name: Range[]; place: Range[]; tags: Range[][]; why: Range[] }
}

/** 検索バーに書いたままの言葉と、確定した絞り込みで探す */
export type SearchFn = (query: string, chips: Filter[]) => Promise<Hit[]>

export interface Found {
  it: Item
  hit: Hit
}

/** 点数が同じなら、opened（最近開いた項目の ID、新しい順）にあるものを開いた順に、ほかは新しい順に並べる */
export function rankHits(lib: Library, hits: Hit[], opened: string[] = []): Found[] {
  const rank = new Map(opened.map((id, i) => [id, i]))
  const rankOf = (it: Item) => rank.get(it.id) ?? rank.size
  return hits
    .flatMap((hit) => {
      const it = lib.byId.get(hit.id)
      return it ? [{ it, hit }] : []
    })
    .toSorted((a, b) => b.hit.score - a.hit.score || rankOf(a.it) - rankOf(b.it) || newerFirst(a.it, b.it))
}

export interface Candidate {
  filter: Filter
  label: string
  /** 補足（種類の名前など） */
  sub?: string
  n: number
}

const CANDIDATES = 6

const keyOf = (f: Filter) =>
  f.kind === 'tag'
    ? `#${f.tag}`
    : f.kind === 'ext'
      ? `.${f.ext}`
      : f.kind === 'not'
        ? `-${f.text}`
        : `@${f.place.project}\n${f.place.group}`

const MARK = { tag: '# ', place: '@ ', ext: '', not: '- ' }

/** 候補を確定したときの絞り込み */
export const chipOf = (c: Candidate): Chip => ({ filter: c.filter, label: MARK[c.filter.kind] + c.label })

/**
 * 打っている途中の「#」「@」「.」の語に合う、タグ・場所・種類。「-」なら、その語を除く候補 1 つ。
 * containing は、「-」の語を含む項目の数
 */
export function candidates(lib: Library, typing: Loose, chips: Filter[], containing = 0): Candidate[] {
  if (typing.kind === 'not') {
    const filter: Filter = { kind: 'not', text: typing.text }
    if (!typing.text || chips.some((f) => keyOf(f) === keyOf(filter))) return []
    return [{ filter, label: typing.raw, n: containing }]
  }
  const all: Candidate[] = []
  if (typing.kind === 'tag')
    for (const [tag, items] of lib.tagGroups()) all.push({ filter: { kind: 'tag', tag }, label: tag, n: items.length })
  else if (typing.kind === 'place') {
    for (const p of lib.projects)
      all.push({
        filter: { kind: 'place', place: { project: p.name, group: null } },
        label: p.name,
        n: lib.inProject(p.name).length,
      })
    for (const g of lib.groups) {
      const place = { project: g.project, group: g.id }
      all.push({ filter: { kind: 'place', place }, label: lib.placeName(place) ?? g.name, n: lib.inGroup(g.id).length })
    }
  } else {
    const byExt = new Map<string, Item[]>()
    for (const it of lib.items) {
      const list = byExt.get(it.ext)
      if (list) list.push(it)
      else byExt.set(it.ext, [it])
    }
    for (const [ext, items] of byExt)
      all.push({ filter: { kind: 'ext', ext }, label: `.${ext}`, sub: lib.formatLabel(items[0]), n: items.length })
  }
  return all
    .filter((c) => !chips.some((f) => keyOf(f) === keyOf(c.filter)))
    .map((c) => ({
      c,
      s: Math.max(strength(fold(c.label.replace(/^\./, '')), typing.text), strength(fold(c.sub ?? ''), typing.text)),
    }))
    .filter((x) => x.s > 0)
    .toSorted((a, b) => b.s - a.s || b.c.n - a.c.n)
    .slice(0, CANDIDATES)
    .map((x) => x.c)
}

/** 操作の名前に q が合うか。続いていれば 2 以上、飛び飛びでも順に入っていれば 1、合わなければ 0 */
function labelScore(label: string, q: string): number {
  const t = fold(q).replace(/\s+/g, '')
  if (!t) return 1
  const f = fold(label)
  const s = strength(f, t)
  if (s) return 1 + s
  let i = 0
  for (const c of f) if (c === t[i]) i++
  return i >= t.length ? 1 : 0
}

/** 操作に q が合うか。英語でも引けるよう、名前に加えて英語の id（plugins・settings など）でも見る */
export const commandScore = (a: { label: string; id: string }, q: string) =>
  Math.max(labelScore(a.label, q), labelScore(a.id, q))

/** 開いた記録の中で、ライブラリに残っている項目 */
export const recentItems = (lib: Library, ids: string[]) => ids.flatMap((id) => lib.byId.get(id) ?? [])
