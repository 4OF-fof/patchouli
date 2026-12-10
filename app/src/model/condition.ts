import { type Item, hasTag } from './library'
import { fold } from './search'

/** 本体が値を決める段 */
export type BuiltinField = 'kind' | 'tag' | 'folder' | 'age' | 'state'

/** プラグインが details と inspect の詳細欄の行に付けた値の段。`<プラグイン ID>:<行の見出し>` */
export type PluginField = `${string}:${string}`

export type Field = BuiltinField | PluginField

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

export const FIELDS: readonly BuiltinField[] = ['kind', 'tag', 'folder', 'age', 'state']

const FIELD_LABELS: Record<BuiltinField, string> = {
  kind: '種類',
  tag: 'タグ',
  folder: 'フォルダ',
  age: '更新日',
  state: '状態',
}

// プラグイン ID に「:」は使えないため、本体の段とも重ならない
export const isPluginField = (f: string): f is PluginField => f.includes(':')

export const pluginField = (plugin: string, label: string): PluginField => `${plugin}:${label}`

/** 段の名前。プラグインの段は行の見出し */
export const fieldLabel = (f: Field) => (isPluginField(f) ? f.slice(f.indexOf(':') + 1) : FIELD_LABELS[f])

export type Age = 'week' | 'month' | 'older'

/** unsorted は未分類、dup は重複あり */
export type State = 'unsorted' | 'dup'

export const AGES: readonly Age[] = ['week', 'month', 'older']

export const STATES: readonly State[] = ['unsorted', 'dup']

const AGE_LABELS: Record<Age, string> = { week: '今週', month: '今月', older: 'それ以前' }

const STATE_LABELS: Record<State, string> = { unsorted: '未分類', dup: '重複あり' }

/** 1 つの項目が複数の値を持てる段。「すべて」を選べる */
export const multiValued = (f: Field) => f === 'tag' || f === 'state' || isPluginField(f)

export const opsOf = (f: Field): Op[] => (multiValued(f) ? ['any', 'all', 'none'] : ['any', 'none'])

export const opLabel = (f: Field, op: Op) =>
  multiValued(f)
    ? { any: 'いずれかを含む', all: 'すべてを含む', none: 'いずれも含まない' }[op]
    : { any: 'いずれか', all: 'いずれか', none: 'いずれでもない' }[op]

const isAge = (v: string): v is Age => v in AGE_LABELS
const isState = (v: string): v is State => v in STATE_LABELS

/** フォルダの ID から名前を引く。folder の値はフォルダの ID */
export type FolderName = (id: string) => string | undefined

/** 札や候補に出す名前。タグは「# 写真」 */
export const valueLabel = (f: Field, v: string, folderName: FolderName) =>
  f === 'tag'
    ? `# ${v}`
    : f === 'folder'
      ? v
        ? (folderName(v) ?? '見つからないフォルダ')
        : 'フォルダなし'
      : f === 'age' && isAge(v)
        ? AGE_LABELS[v]
        : f === 'state' && isState(v)
          ? STATE_LABELS[v]
          : v

/** 段の外に出す札の名前。プラグインの段の値は、それだけでは何の値かわからないため段の名前を添える */
export const chipLabel = (f: Field, v: string, folderName: FolderName) =>
  isPluginField(f) ? `${fieldLabel(f)}「${v}」` : valueLabel(f, v, folderName)

/** フォルダにもタグにも入っていない */
const unsorted = (it: Item) => !it.folder && !it.tags.length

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
  folderName: FolderName
  /** 項目のフォルダと、その外側のフォルダの ID。ライブラリの直下なら空 */
  foldersOf: (it: Item) => string[]
  /** 項目がプラグインの段で持つ値 */
  pluginValues: (it: Item, f: PluginField) => readonly string[]
  /** 項目が値を持つプラグインの段 */
  pluginFields: (it: Item) => readonly PluginField[]
}

/** 項目がその段で持つ値。タグは付いているものだけで、上の階層は含めない */
export const valuesOf = (f: Field, it: Item, facts: Facts, today: Date): readonly string[] =>
  isPluginField(f)
    ? facts.pluginValues(it, f)
    : f === 'kind'
      ? [facts.kindOf(it)]
      : f === 'tag'
        ? it.tags
        : f === 'folder'
          ? it.folder
            ? facts.foldersOf(it)
            : ['']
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

/** 普段の絞り込みの列の形。段ごとに選んだ値。選んでいない段はないか空 */
export type Simple = Partial<Record<Field, string[]>>

/** s で段 f に選んだ値 */
export const pickedIn = (s: Simple, f: Field): string[] => s[f] ?? []

/** s で値を選んでいる段。本体の段、プラグインの段の順 */
export const fieldsIn = (s: Simple): Field[] => [...FIELDS, ...Object.keys(s).filter(isPluginField)]

/**
 * 普段の列で表せるなら、その形にする。全体が「すべて」で、段ごとに「いずれか」の行が 1 つまでのとき表せる。
 * 行が 1 つのまとまりと、値が 1 つの「すべて」は、同じ意味の行として扱う。「いずれでもない」の行があると表せない
 */
export function simpleOf(c: Condition): Simple | undefined {
  const { match, rules } = pruned(c)
  if (match === 'any' && rules.length > 1) return undefined
  const s: Simple = {}
  for (const e of rules) {
    const r = isGroup(e) ? (e.rules.length === 1 ? e.rules[0] : undefined) : e
    if (!r || r.op === 'none' || (r.op === 'all' && r.values.length > 1) || pickedIn(s, r.field).length)
      return undefined
    s[r.field] = r.values
  }
  return s
}

export const fromSimple = (name: string, s: Simple): Condition => ({
  name,
  match: 'all',
  rules: fieldsIn(s).flatMap((field): Rule[] => {
    const values = pickedIn(s, field)
    return values.length ? [{ field, op: 'any', values }] : []
  }),
})

/** 詳細な絞り込みの行 1 つの札。any は値を並べ、all は「をすべて含む」を添え、none は「除外：」を付ける */
export const ruleLabel = (r: Rule, folderName: FolderName) => {
  const vs = r.values.map((v) => chipLabel(r.field, v, folderName)).join('・')
  return r.op === 'none' ? `除外：${vs}` : r.op === 'all' && r.values.length > 1 ? `${vs} をすべて含む` : vs
}

const joined = (m: Match, xs: string[]) => xs.join(m === 'any' ? ' または ' : '・')

/** 条件を 1 行の文にする。フォルダの画面のスマートフォルダの行に出す */
export function describe(c: Condition, folderName: FolderName): string {
  const name = c.name.trim() ? [`名前：${c.name.trim()}`] : []
  const { match, rules } = pruned(c)
  const label = (r: Rule) => ruleLabel(r, folderName)
  const parts = rules.map((e) => (isGroup(e) ? `（${joined(e.match, e.rules.map(label))}）` : label(e)))
  return [...name, joined(match, parts)].filter(Boolean).join('・')
}

/** 値の付け替え。タグの名前を変えたときに使う */
export const withValues = (c: Condition, field: Field, re: (v: string) => string): Condition => {
  const rule = (r: Rule): Rule => (r.field === field ? { ...r, values: [...new Set(r.values.map(re))] } : r)
  return { ...c, rules: c.rules.map((e) => (isGroup(e) ? { ...e, rules: e.rules.map(rule) } : rule(e))) }
}

// プラグインの段は、プラグインを外していても条件に残す
const isField = (x: unknown): x is Field =>
  typeof x === 'string' && ((FIELDS as readonly string[]).includes(x) || x.indexOf(':') > 0)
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
