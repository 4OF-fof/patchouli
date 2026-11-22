/*
 * 見本のノートの本文の処理。開発時だけ使い、リリースビルドには含めない。
 * デスクトップでは src-tauri/core/src/library/text.rs と src-tauri/core/src/search/ が同じことをする。
 */
import { FENCE_RE, type Item, type Library, hasTag, inlineText, refsOf } from '../model/library'
import {
  type Filter,
  type Hit,
  type Loose,
  type Range,
  fold,
  foldMap,
  markTerms,
  parseQuery,
  strength,
} from '../model/search'

export function plainText(body: string): string {
  return body
    .split('\n')
    .filter((l) => !FENCE_RE.test(l) && !/^\s*\|?\s*:?-{3,}/.test(l))
    .map((l) =>
      inlineText(
        l
          .replace(/^ {0,3}#{1,6}\s+/, '')
          .replace(/^\s*(?:>\s?)+/, '')
          .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, ''),
      ).replace(/\|/g, ' '),
    )
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const EXCERPT = 400

/** 本文から作る抜粋とリンク先を入れた項目 */
export const withBody = (it: Item, body: string): Item => {
  const { excerpt: _, links: __, ...rest } = it
  const excerpt = plainText(body).slice(0, EXCERPT)
  const links = refsOf(body)
  return { ...rest, ...(excerpt && { excerpt }), ...(links.length && { links }) }
}

interface Doc {
  name: string
  aliases: string[]
  tags: string[]
  memo: string
  plain: string
  body: string
  ext: string
  label: string
  place: string
}

const docOf = (lib: Library, it: Item, body: string): Doc => {
  const plain = it.note ? plainText(body) : ''
  return {
    name: fold(it.name),
    aliases: (it.aliases ?? []).map(fold),
    tags: it.tags.map(fold),
    memo: fold(it.memo),
    plain,
    body: fold(plain),
    ext: fold(it.ext),
    label: fold(lib.formatLabel(it)),
    place: fold(lib.placeName(it) ?? ''),
  }
}

const W = { name: 6, alias: 6, tag: 4, memo: 3, place: 2, body: 1, ext: 1 }
type Field = keyof typeof W

const best = (fs: string[], t: string) => Math.max(0, ...fs.map((f) => strength(f, t)))

const contains = (d: Doc, t: string) =>
  [d.name, d.memo, d.place, d.body, d.ext, ...d.aliases, ...d.tags].some((f) => f.includes(t))

function fits(d: Doc, l: Loose) {
  if (!l.text) return true
  if (l.kind === 'tag') return d.tags.some((t) => t.includes(l.text))
  if (l.kind === 'place') return d.place.includes(l.text)
  if (l.kind === 'not') return !contains(d, l.text)
  return d.ext.startsWith(l.text) || d.label.includes(l.text)
}

function around(text: string, t: string) {
  const m = foldMap(text)
  const i = m.text.indexOf(t)
  if (i < 0) return text.slice(0, 24)
  const p = m.from[i] ?? 0
  const end = m.to[i + t.length - 1]
  return `…${text.slice(Math.max(0, p - 8), end === undefined ? p + 16 : end + 16)}…`
}

function marksOf(text: string, terms: string[]): Range[] {
  const m = foldMap(text)
  const on: Range[] = []
  for (const t of terms) {
    for (let i = m.text.indexOf(t); i >= 0; i = m.text.indexOf(t, i + t.length))
      on.push([m.from[i] ?? 0, m.to[i + t.length - 1] ?? text.length])
  }
  const out: Range[] = []
  for (const r of on.toSorted((a, b) => a[0] - b[0])) {
    const last = out.at(-1)
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else out.push([r[0], r[1]])
  }
  return out
}

/** 見本の検索。src-tauri/core/src/search/mod.rs の search と同じ当たり方にする */
export function searchSample(lib: Library, bodyOf: (id: string) => string, query: string, chips: Filter[]): Hit[] {
  const q = parseQuery(query)
  const terms = markTerms(q)
  const inGroups = new Map(
    chips.flatMap((f) =>
      f.kind === 'place' && f.place.group ? [[f.place.group, new Set(lib.inGroup(f.place.group))]] : [],
    ),
  )
  const matches = (it: Item, d: Doc, f: Filter) =>
    f.kind === 'tag'
      ? hasTag(it, f.tag)
      : f.kind === 'ext'
        ? it.ext === f.ext
        : f.kind === 'not'
          ? !contains(d, fold(f.text))
          : f.place.group
            ? !!inGroups.get(f.place.group)?.has(it)
            : it.project === f.place.project
  const out: Hit[] = []
  for (const it of lib.items) {
    const d = docOf(lib, it, it.note ? bodyOf(it.id) : '')
    if (!chips.every((f) => matches(it, d, f))) continue
    if (!q.loose.every((l) => fits(d, l))) continue
    let score = 0
    const why: string[] = []
    const ok = q.terms.every((t) => {
      const by: [Field, number][] = [
        ['name', strength(d.name, t)],
        ['alias', best(d.aliases, t)],
        ['tag', best(d.tags, t)],
        ['memo', strength(d.memo, t)],
        ['place', strength(d.place, t)],
        ['body', d.body.includes(t) ? 1 : 0],
        ['ext', strength(d.ext, t)],
      ]
      const [field, s] = by.reduce((a, b) => (W[b[0]] * b[1] > W[a[0]] * a[1] ? b : a))
      if (!s) return false
      score += W[field] * s
      if (field === 'alias') {
        const a = it.aliases?.find((x) => fold(x).includes(t))
        if (a) why.push(`別名 ${a}`)
      } else if (field === 'memo') why.push(`メモ ${around(it.memo, t)}`)
      else if (field === 'body') why.push(`本文 ${around(d.plain, t)}`)
      return true
    })
    if (!ok) continue
    const place = lib.placeName(it) ?? undefined
    const w = why.join(' | ') || undefined
    out.push({
      id: it.id,
      score,
      ...(place && { place }),
      ...(w && { why: w }),
      marks: {
        name: marksOf(it.name, terms),
        place: place ? marksOf(place, terms) : [],
        tags: it.tags.map((t) => marksOf(t, terms)),
        why: w ? marksOf(w, terms) : [],
      },
    })
  }
  return out.toSorted((a, b) => b.score - a.score)
}
