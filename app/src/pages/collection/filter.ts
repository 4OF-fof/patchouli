import { type Item, hasTag } from '../../model/library'
import { fold } from '../../model/search'

export type Age = 'week' | 'month' | 'older'

/** unsorted は未分類、dup は重複あり */
export type State = 'unsorted' | 'dup'

/** 同じ段の中はどれかに当たれば残し、段どうしはすべてに当たるものを残す。 */
export interface CollectionFilter {
  name: string
  kinds: string[]
  tags: string[]
  /** '' は所属なし */
  projects: string[]
  ages: Age[]
  states: State[]
}

export type FacetKey = 'kinds' | 'tags' | 'projects' | 'ages' | 'states'

export const NO_FILTER: CollectionFilter = { name: '', kinds: [], tags: [], projects: [], ages: [], states: [] }

export const filtering = (f: CollectionFilter) =>
  !!f.name.trim() ||
  f.kinds.length > 0 ||
  f.tags.length > 0 ||
  f.projects.length > 0 ||
  f.ages.length > 0 ||
  f.states.length > 0

const AGE_LABELS: Record<Age, string> = { week: '今週', month: '今月', older: 'それ以前' }

const STATE_LABELS: Record<State, string> = { unsorted: '未分類', dup: '重複あり' }

/** 所属（プロジェクト・グループ）もタグもない */
const unsorted = (it: Item) => !it.project && !it.group && !it.tags.length

const statesOf = (it: Item, isDup: (it: Item) => boolean): State[] => [
  ...(unsorted(it) ? (['unsorted'] as const) : []),
  ...(isDup(it) ? (['dup'] as const) : []),
]

/** moved は何日前に更新したか。週は月曜から数える */
export const ageOf = (it: Item, today = new Date()): Age =>
  it.moved <= (today.getDay() + 6) % 7 ? 'week' : it.moved < today.getDate() ? 'month' : 'older'

export const matcher = (f: CollectionFilter, kindOf: (it: Item) => string, isDup: (it: Item) => boolean) => {
  const q = fold(f.name.trim())
  const today = new Date()
  return (it: Item) =>
    (!q || fold(it.name).includes(q)) &&
    (!f.kinds.length || f.kinds.includes(kindOf(it))) &&
    (!f.tags.length || f.tags.some((t) => hasTag(it, t))) &&
    (!f.projects.length || f.projects.includes(it.project ?? '')) &&
    (!f.ages.length || f.ages.includes(ageOf(it, today))) &&
    (!f.states.length || statesOf(it, isDup).some((s) => f.states.includes(s)))
}

export interface FacetOption {
  value: string
  label: string
  count: number
}

export interface Facet {
  key: FacetKey
  label: string
  options: FacetOption[]
}

const counted = (values: string[], label: (v: string) => string = (v) => v): FacetOption[] => {
  const m = new Map<string, number>()
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1)
  return [...m]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja'))
    .map(([value, count]) => ({ value, label: label(value), count }))
}

/**
 * 絞り込みの列の段。候補とその並びは絞り込む前の項目から決め、選んでも候補が消えたり動いたりしないようにする。
 * 件数は、ほかの段と名前で絞ったあとの項目で数える
 */
export const facetsOf = (
  items: Item[],
  kindOf: (it: Item) => string,
  isDup: (it: Item) => boolean,
  f: CollectionFilter = NO_FILTER,
): Facet[] => {
  const today = new Date()
  const valuesOf: Record<FacetKey, (it: Item) => string[]> = {
    kinds: (it) => [kindOf(it)],
    tags: (it) => it.tags,
    projects: (it) => [it.project ?? ''],
    ages: (it) => [ageOf(it, today)],
    states: (it) => statesOf(it, isDup),
  }
  const countsOf = (key: FacetKey) => {
    const m = new Map<string, number>()
    for (const it of items.filter(matcher({ ...f, [key]: [] }, kindOf, isDup)))
      for (const v of valuesOf[key](it)) m.set(v, (m.get(v) ?? 0) + 1)
    return m
  }
  const facet = (key: FacetKey, label: string, options: Omit<FacetOption, 'count'>[]): Facet => {
    const now = countsOf(key)
    return { key, label, options: options.map((o) => ({ ...o, count: now.get(o.value) ?? 0 })) }
  }
  return [
    facet('kinds', '種類', counted(items.map(kindOf))),
    facet('tags', 'タグ', counted(items.flatMap((it) => it.tags))),
    facet(
      'projects',
      'プロジェクト',
      counted(
        items.map((it) => it.project ?? ''),
        (v) => v || '所属なし',
      ),
    ),
    facet(
      'ages',
      '更新日',
      (['week', 'month', 'older'] as const).map((a) => ({ value: a, label: AGE_LABELS[a] })),
    ),
    facet(
      'states',
      '状態',
      (['unsorted', 'dup'] as const)
        .filter((s) => items.some((it) => statesOf(it, isDup).includes(s)))
        .map((s) => ({ value: s, label: STATE_LABELS[s] })),
    ),
  ]
}

const isAge = (v: string): v is Age => v in AGE_LABELS
const isState = (v: string): v is State => v in STATE_LABELS

/** 札に出す名前。タグは「# 写真」 */
export const chipLabel = (key: FacetKey, value: string) =>
  key === 'tags'
    ? `# ${value}`
    : key === 'projects'
      ? value || '所属なし'
      : key === 'ages' && isAge(value)
        ? AGE_LABELS[value]
        : key === 'states' && isState(value)
          ? STATE_LABELS[value]
          : value
