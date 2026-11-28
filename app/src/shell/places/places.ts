import { type Item, type Library, type Place, ROOT, placeOf, samePlace } from '../../model/library'
import { fold } from '../../model/search'

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ja')

/** 項目が入っている所属。重なりは除く。 */
export const placesOf = (items: Item[]): Place[] =>
  items.reduce<Place[]>((out, it) => (out.some((p) => samePlace(p, it)) ? out : [...out, placeOf(it)]), [])

/** 所属なし、各プロジェクト、その中のグループを、親の次に子が来る順に並べる。 */
export function allPlaces(lib: Library): Place[] {
  const groups = (project: string | null, parent: string | null): Place[] =>
    lib.groups
      .filter((g) => g.project === project && g.parent === parent)
      .toSorted(byName)
      .flatMap((g) => [{ project, group: g.id }, ...groups(project, g.id)])
  return [
    ROOT,
    ...groups(null, null),
    ...lib.projects.toSorted(byName).flatMap((p) => [{ project: p.name, group: null }, ...groups(p.name, null)]),
  ]
}

const SEP = /[/／]/

/** 「プロジェクト / グループ / …」の形で比べられるよう、表記と区切りの空白をそろえる。 */
export const foldPath = (s: string) =>
  fold(s.trim())
    .split(SEP)
    .map((x) => x.trim())
    .join(' / ')

/** 入力した名前を「/」で区切る。空の段があれば undefined。 */
export function pathOf(q: string): string[] | undefined {
  const path = q.split(SEP).map((x) => x.trim())
  return path.every(Boolean) ? path : undefined
}

const same = (a: string, b: string) => fold(a) === fold(b)

/**
 * 名前の並びのうち、すでにある所属の部分と、作る名前。
 * 先頭はプロジェクト、続きはその中のグループ。at がなければ先頭のプロジェクトから作る。
 */
export function resolvePath(lib: Library, path: string[]): { at?: Place; rest: string[] } {
  const [head = '', ...tail] = path
  const project = lib.projects.find((p) => same(p.name, head))
  if (!project) return { rest: path }
  let at: Place = { project: project.name, group: null }
  for (const [k, name] of tail.entries()) {
    const g = lib.groupsIn(at).find((x) => same(x.name, name))
    if (!g) return { at, rest: tail.slice(k) }
    at = { project: project.name, group: g.id }
  }
  return { at, rest: [] }
}
