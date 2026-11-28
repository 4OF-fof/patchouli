import type { Item } from '../../model/library'
import {
  AGES,
  type Condition,
  type Entry,
  FIELDS,
  FIELD_LABELS,
  type Facts,
  type Field,
  type Match,
  type Rule,
  STATES,
  type Simple,
  fromSimple,
  isGroup,
  matcher,
  pruned,
  ruleLabel,
  simpleOf,
  statesOf,
  valueLabel,
  valuesOf,
} from '../../model/condition'

export interface FacetOption {
  value: string
  label: string
  count: number
}

export interface Facet {
  key: Field
  label: string
  options: FacetOption[]
}

const counted = (values: string[]) => {
  const m = new Map<string, number>()
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1)
  return [...m].toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja')).map(([v]) => v)
}

/** 条件に書いてある値。項目が持っていなくても候補に出し、外せるようにする */
const usedValues = (c: Condition, f: Field) =>
  c.rules.flatMap((e) => (isGroup(e) ? e.rules : [e])).flatMap((r) => (r.field === f ? r.values : []))

/** 段ごとに、候補の値を並び順に並べる。並びは絞り込む前の項目から決め、選んでも候補が消えたり動いたりしないようにする */
export function candidatesOf(items: Item[], facts: Facts, c: Condition, f: Field): string[] {
  const base =
    f === 'kind'
      ? counted(items.map(facts.kindOf))
      : f === 'tag'
        ? counted(items.flatMap((it) => it.tags))
        : f === 'project'
          ? counted(items.map((it) => it.project ?? ''))
          : f === 'age'
            ? [...AGES]
            : STATES.filter((s) => items.some((it) => statesOf(it, facts.isDup).includes(s)))
  const has = new Set(base)
  return [...base, ...new Set(usedValues(c, f).filter((v) => !has.has(v)))]
}

/** 候補に出す名前。段の名前で何の値かわかるので、タグに「#」を付けない */
const optionLabel = (f: Field, v: string) => (f === 'tag' ? v : valueLabel(f, v))

const countsIn = (items: Item[], facts: Facts, f: Field) => {
  const today = new Date()
  const m = new Map<string, number>()
  for (const it of items) for (const v of valuesOf(f, it, facts, today)) m.set(v, (m.get(v) ?? 0) + 1)
  return m
}

/** 詳細な絞り込みで値を選ぶ候補。件数はほかの条件によらず、すべての項目で数える */
export function choicesOf(items: Item[], facts: Facts, c: Condition, f: Field): FacetOption[] {
  const m = countsIn(items, facts, f)
  return candidatesOf(items, facts, c, f).map((value) => ({
    value,
    label: optionLabel(f, value),
    count: m.get(value) ?? 0,
  }))
}

const NONE: Simple[Field] = { in: [], out: [] }

/**
 * 普段の絞り込みの列の段。件数は、ほかの段と名前で絞ったあとの項目で数える。
 * 条件が普段の列で表せないときは、絞り込む前の項目で数える
 */
export function facetsOf(items: Item[], facts: Facts, c: Condition, fields: readonly Field[]): Facet[] {
  const s = simpleOf(c)
  const countsOf = (f: Field) => {
    const rest = s ? fromSimple(c.name, { ...s, [f]: NONE }) : undefined
    return countsIn(rest ? items.filter(matcher(rest, facts)) : items, facts, f)
  }
  return fields.map((key) => {
    const now = countsOf(key)
    return {
      key,
      label: FIELD_LABELS[key],
      options: candidatesOf(items, facts, c, key).map((value) => ({
        value,
        label: optionLabel(key, value),
        count: now.get(value) ?? 0,
      })),
    }
  })
}

export interface ChipLeaf {
  id: string
  kind: 'state' | 'tag' | 'project'
  label: string
  excluded?: boolean
  remove: () => void
}

export interface ChipGroup {
  id: string
  match: Match
  chips: ChipLeaf[]
}

export type ChipNode = ChipLeaf | ChipGroup

export const isChipGroup = (n: ChipNode): n is ChipGroup => 'chips' in n

const CHIP_KIND = { kind: 'state', tag: 'tag', project: 'project', age: 'state', state: 'state' } as const

export const chipKindOf = (f: Field) => CHIP_KIND[f]

/**
 * 条件の札。普段の列で表せる条件は値ごとに 1 枚、表せない条件は行ごとに 1 枚にし、まとまりは ChipGroup にまとめる。
 * match が any のときは札のあいだを「または」でつなぐ
 */
export function chipsOf(c: Condition, set: (c: Condition) => void): { match: Match; nodes: ChipNode[] } {
  const name = c.name.trim()
  const nameChip: ChipLeaf[] = name
    ? [{ id: 'name', kind: 'state', label: `名前：${name}`, remove: () => set({ ...c, name: '' }) }]
    : []
  const s = simpleOf(c)
  if (s) {
    const leaf = (f: Field, v: string, excluded: boolean): ChipLeaf => ({
      id: `${f}:${excluded ? '-' : ''}${v}`,
      kind: CHIP_KIND[f],
      label: excluded ? `除外：${valueLabel(f, v)}` : valueLabel(f, v),
      excluded,
      remove: () =>
        set(
          fromSimple(c.name, {
            ...s,
            [f]: excluded
              ? { ...s[f], out: s[f].out.filter((x) => x !== v) }
              : { ...s[f], in: s[f].in.filter((x) => x !== v) },
          }),
        ),
    })
    return {
      match: 'all',
      nodes: [
        ...nameChip,
        ...FIELDS.flatMap((f) => [...s[f].in.map((v) => leaf(f, v, false)), ...s[f].out.map((v) => leaf(f, v, true))]),
      ],
    }
  }
  const p = pruned(c)
  const without = (i: number, j?: number): Condition => ({
    ...p,
    rules: p.rules.flatMap((e, k): Entry[] => {
      if (k !== i) return [e]
      if (j === undefined || !isGroup(e)) return []
      const rules = e.rules.filter((_, x) => x !== j)
      return rules.length ? [{ ...e, rules }] : []
    }),
  })
  const leaf = (r: Rule, id: string, remove: () => void): ChipLeaf => ({
    id,
    kind: CHIP_KIND[r.field],
    label: ruleLabel(r),
    excluded: r.op === 'none',
    remove,
  })
  return {
    match: p.match,
    nodes: [
      ...nameChip,
      ...p.rules.map((e, i): ChipNode =>
        isGroup(e)
          ? {
              id: `g${i}`,
              match: e.match,
              chips: e.rules.map((r, j) => leaf(r, `g${i}:${j}`, () => set(without(i, j)))),
            }
          : leaf(e, `r${i}`, () => set(without(i))),
      ),
    ],
  }
}

/** 普段の列で候補を押したとき。選んでいなければ選び、選んでいれば除外し、除外していれば外す */
export function cycled(c: Condition, f: Field, value: string): Condition {
  const s = simpleOf(c)
  if (!s) return c
  const at = s[f]
  const next = at.in.includes(value)
    ? { in: at.in.filter((v) => v !== value), out: [...at.out, value] }
    : at.out.includes(value)
      ? { in: at.in, out: at.out.filter((v) => v !== value) }
      : { in: [...at.in, value], out: at.out }
  return fromSimple(c.name, { ...s, [f]: next })
}
