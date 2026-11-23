import { type Item, hasTag } from '../../model/library'
import { fold } from '../../model/search'

export type Age = 'week' | 'month' | 'older'

/** 同じ段の中はどれかに当たれば残し、段どうしはすべてに当たるものを残す。 */
export interface CollectionFilter {
  name: string
  kinds: string[]
  tags: string[]
  /** '' は所属なし */
  projects: string[]
  ages: Age[]
}

export type FacetKey = 'kinds' | 'tags' | 'projects' | 'ages'

export const NO_FILTER: CollectionFilter = { name: '', kinds: [], tags: [], projects: [], ages: [] }

export const filtering = (f: CollectionFilter) =>
  !!f.name.trim() || f.kinds.length > 0 || f.tags.length > 0 || f.projects.length > 0 || f.ages.length > 0

const AGE_LABELS: Record<Age, string> = { week: '今週', month: '今月', older: 'それ以前' }

/** moved は何日前に更新したか。週は月曜から数える */
export const ageOf = (it: Item, today = new Date()): Age =>
  it.moved <= (today.getDay() + 6) % 7 ? 'week' : it.moved < today.getDate() ? 'month' : 'older'

export const matcher = (f: CollectionFilter, kindOf: (it: Item) => string) => {
  const q = fold(f.name.trim())
  const today = new Date()
  return (it: Item) =>
    (!q || fold(it.name).includes(q)) &&
    (!f.kinds.length || f.kinds.includes(kindOf(it))) &&
    (!f.tags.length || f.tags.some((t) => hasTag(it, t))) &&
    (!f.projects.length || f.projects.includes(it.project ?? '')) &&
    (!f.ages.length || f.ages.includes(ageOf(it, today)))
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

/** 絞り込みの列の段。件数は絞り込む前の項目で数える */
export const facetsOf = (items: Item[], kindOf: (it: Item) => string): Facet[] => {
  const today = new Date()
  const ages = counted(items.map((it) => ageOf(it, today)))
  return [
    { key: 'kinds', label: '種類', options: counted(items.map(kindOf)) },
    { key: 'tags', label: 'タグ', options: counted(items.flatMap((it) => it.tags)) },
    {
      key: 'projects',
      label: 'プロジェクト',
      options: counted(
        items.map((it) => it.project ?? ''),
        (v) => v || '所属なし',
      ),
    },
    {
      key: 'ages',
      label: '更新日',
      options: (['week', 'month', 'older'] as const).map((a) => ({
        value: a,
        label: AGE_LABELS[a],
        count: ages.find((o) => o.value === a)?.count ?? 0,
      })),
    },
  ]
}

const isAge = (v: string): v is Age => v in AGE_LABELS

/** 札に出す名前。タグは「# 写真」 */
export const chipLabel = (key: FacetKey, value: string) =>
  key === 'tags'
    ? `# ${value}`
    : key === 'projects'
      ? value || '所属なし'
      : key === 'ages' && isAge(value)
        ? AGE_LABELS[value]
        : value
