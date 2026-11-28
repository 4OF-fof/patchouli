import { type Item, hasTag } from './library'
import { fold } from './search'

export type Field = 'kind' | 'tag' | 'project' | 'age' | 'state'

/** any はいずれか、all はすべて、none はいずれでもない */
export type Op = 'any' | 'all' | 'none'

export type Match = 'all' | 'any'

export interface Rule {
  field: Field
  op: Op
  values: string[]
}

export interface RuleGroup {
  match: Match
  rules: Rule[]
}

export type Entry = Rule | RuleGroup

/** 一覧の絞り込みの条件。name は全体にかかり、rules は match で組み合わせる。まとまりの入れ子は 1 段まで */
export interface Condition {
  name: string
  match: Match
  rules: Entry[]
}

export const NO_CONDITION: Condition = { name: '', match: 'all', rules: [] }

export const FIELDS: readonly Field[] = ['kind', 'tag', 'project', 'age', 'state']

export const FIELD_LABELS: Record<Field, string> = {
  kind: '種類',
  tag: 'タグ',
  project: 'プロジェクト',
  age: '更新日',
  state: '状態',
}

export type Age = 'week' | 'month' | 'older'

/** unsorted は未分類、dup は重複あり */
export type State = 'unsorted' | 'dup'

export const AGES: readonly Age[] = ['week', 'month', 'older']

export const STATES: readonly State[] = ['unsorted', 'dup']

const AGE_LABELS: Record<Age, string> = { week: '今週', month: '今月', older: 'それ以前' }

const STATE_LABELS: Record<State, string> = { unsorted: '未分類', dup: '重複あり' }

/** 1 つの項目が複数の値を持てる段。「すべて」を選べる */
export const multiValued = (f: Field) => f === 'tag' || f === 'state'

export const opsOf = (f: Field): Op[] => (multiValued(f) ? ['any', 'all', 'none'] : ['any', 'none'])

export const opLabel = (f: Field, op: Op) =>
  multiValued(f)
    ? { any: 'いずれかを含む', all: 'すべてを含む', none: 'いずれも含まない' }[op]
    : { any: 'いずれか', all: 'いずれか', none: 'いずれでもない' }[op]

const isAge = (v: string): v is Age => v in AGE_LABELS
const isState = (v: string): v is State => v in STATE_LABELS

/** 札や候補に出す名前。タグは「# 写真」 */
export const valueLabel = (f: Field, v: string) =>
  f === 'tag'
    ? `# ${v}`
    : f === 'project'
      ? v || '所属なし'
      : f === 'age' && isAge(v)
        ? AGE_LABELS[v]
        : f === 'state' && isState(v)
          ? STATE_LABELS[v]
          : v

/** 所属（プロジェクト・グループ）もタグもない */
const unsorted = (it: Item) => !it.project && !it.group && !it.tags.length

export const statesOf = (it: Item, isDup: (it: Item) => boolean): State[] => [
  ...(unsorted(it) ? (['unsorted'] as const) : []),
  ...(isDup(it) ? (['dup'] as const) : []),
]

/** moved は何日前に更新したか。週は月曜から数える */
export const ageOf = (it: Item, today = new Date()): Age =>
  it.moved <= (today.getDay() + 6) % 7 ? 'week' : it.moved < today.getDate() ? 'month' : 'older'

/** 項目の種類と重複の見分け方。種類は形式の名前で、プラグインから決まる */
export interface Facts {
  kindOf: (it: Item) => string
  isDup: (it: Item) => boolean
}

/** 項目がその段で持つ値。タグは付いているものだけで、上の階層は含めない */
export const valuesOf = (f: Field, it: Item, facts: Facts, today: Date): string[] =>
  f === 'kind'
    ? [facts.kindOf(it)]
    : f === 'tag'
      ? it.tags
      : f === 'project'
        ? [it.project ?? '']
        : f === 'age'
          ? [ageOf(it, today)]
          : statesOf(it, facts.isDup)

const hasValue = (f: Field, v: string, it: Item, facts: Facts, today: Date) =>
  f === 'tag' ? hasTag(it, v) : valuesOf(f, it, facts, today).includes(v)

export const isGroup = (e: Entry): e is RuleGroup => 'rules' in e

/** 値のない行と、行のないまとまりを除く */
export const pruned = (c: Condition): Condition => ({
  ...c,
  rules: c.rules.flatMap((e): Entry[] => {
    if (!isGroup(e)) return e.values.length ? [e] : []
    const rules = e.rules.filter((r) => r.values.length)
    return rules.length ? [{ ...e, rules }] : []
  }),
})

export const narrowing = (c: Condition) => !!c.name.trim() || pruned(c).rules.length > 0

export function matcher(c: Condition, facts: Facts) {
  const q = fold(c.name.trim())
  const today = new Date()
  const { match, rules } = pruned(c)
  return (it: Item) => {
    if (q && !fold(it.name).includes(q)) return false
    const has = (f: Field, v: string) => hasValue(f, v, it, facts, today)
    const rule = (r: Rule) =>
      r.op === 'all'
        ? r.values.every((v) => has(r.field, v))
        : r.values.some((v) => has(r.field, v)) === (r.op === 'any')
    const entry = (e: Entry) => (isGroup(e) ? (e.match === 'all' ? e.rules.every(rule) : e.rules.some(rule)) : rule(e))
    return match === 'all' ? rules.every(entry) : !rules.length || rules.some(entry)
  }
}

/** 普段の絞り込みの列の形。段ごとに選んだ値（in）と除外した値（out） */
export type Simple = Record<Field, { in: string[]; out: string[] }>

const emptySimple = (): Simple => ({
  kind: { in: [], out: [] },
  tag: { in: [], out: [] },
  project: { in: [], out: [] },
  age: { in: [], out: [] },
  state: { in: [], out: [] },
})

/**
 * 普段の列で表せるなら、その形にする。全体が「すべて」で、段ごとに「いずれか」の行が 1 つまでのとき表せる。
 * 行が 1 つのまとまりと、値が 1 つの「すべて」は、同じ意味の行として扱う
 */
export function simpleOf(c: Condition): Simple | undefined {
  const { match, rules } = pruned(c)
  if (match === 'any' && rules.length > 1) return undefined
  const s = emptySimple()
  for (const e of rules) {
    const r = isGroup(e) ? (e.rules.length === 1 ? e.rules[0] : undefined) : e
    if (!r) return undefined
    const at = s[r.field]
    if (r.op === 'none') at.out = [...new Set([...at.out, ...r.values])]
    else if ((r.op === 'any' || r.values.length === 1) && !at.in.length) at.in = r.values
    else return undefined
  }
  return s
}

export const fromSimple = (name: string, s: Simple): Condition => ({
  name,
  match: 'all',
  rules: FIELDS.flatMap((field): Rule[] => [
    ...(s[field].in.length ? [{ field, op: 'any' as const, values: s[field].in }] : []),
    ...(s[field].out.length ? [{ field, op: 'none' as const, values: s[field].out }] : []),
  ]),
})

/** 詳細な絞り込みの行 1 つの札。any は値を並べ、all は「をすべて含む」を添え、none は「除外：」を付ける */
export const ruleLabel = (r: Rule) => {
  const vs = r.values.map((v) => valueLabel(r.field, v)).join('・')
  return r.op === 'none' ? `除外：${vs}` : r.op === 'all' && r.values.length > 1 ? `${vs} をすべて含む` : vs
}

/** 条件を 1 行の文にする。コレクションの行に出す */
export function describe(c: Condition): string {
  const name = c.name.trim() ? [`名前：${c.name.trim()}`] : []
  const s = simpleOf(c)
  if (s)
    return [
      ...name,
      ...FIELDS.flatMap((f) => [
        ...s[f].in.map((v) => valueLabel(f, v)),
        ...s[f].out.map((v) => `除外：${valueLabel(f, v)}`),
      ]),
    ].join('・')
  const join = (m: Match, xs: string[]) => xs.join(m === 'any' ? ' または ' : '・')
  const { match, rules } = pruned(c)
  const parts = rules.map((e) => (isGroup(e) ? `（${join(e.match, e.rules.map(ruleLabel))}）` : ruleLabel(e)))
  return [...name, join(match, parts)].filter(Boolean).join('・')
}

/** 値の付け替え。タグとプロジェクトの名前を変えたときに使う */
export const withValues = (c: Condition, field: Field, re: (v: string) => string): Condition => {
  const rule = (r: Rule): Rule => (r.field === field ? { ...r, values: [...new Set(r.values.map(re))] } : r)
  return { ...c, rules: c.rules.map((e) => (isGroup(e) ? { ...e, rules: e.rules.map(rule) } : rule(e))) }
}

const isField = (x: unknown): x is Field => typeof x === 'string' && (FIELDS as readonly string[]).includes(x)
const isOp = (x: unknown): x is Op => x === 'any' || x === 'all' || x === 'none'
const isMatch = (x: unknown): x is Match => x === 'all' || x === 'any'
const strings = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [])
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null

const ruleOf = (x: unknown): Rule | undefined =>
  isRecord(x) && isField(x.field) && isOp(x.op) ? { field: x.field, op: x.op, values: strings(x.values) } : undefined

/** ファイルから読んだ条件。形の合わない行は捨てる */
export function conditionOf(x: unknown): Condition {
  if (!isRecord(x)) return NO_CONDITION
  const rules = (Array.isArray(x.rules) ? x.rules : []).flatMap((e): Entry[] => {
    if (isRecord(e) && Array.isArray(e.rules) && isMatch(e.match))
      return [{ match: e.match, rules: e.rules.flatMap((r) => ruleOf(r) ?? []) }]
    const r = ruleOf(e)
    return r ? [r] : []
  })
  return { name: typeof x.name === 'string' ? x.name : '', match: isMatch(x.match) ? x.match : 'all', rules }
}
