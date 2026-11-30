import { type Item, type Library, type Place, ROOT, placeOf, samePlace } from '../../model/library'
import { fold } from '../../model/search'

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ja')

/** 項目が入っているフォルダ。重なりは除く。 */
export const placesOf = (items: Item[]): Place[] =>
  items.reduce<Place[]>((out, it) => (out.some((p) => samePlace(p, it)) ? out : [...out, placeOf(it)]), [])

/** 項目を入れられる中のフォルダ。中を素材として扱わない拡張フォルダは除く。 */
const inside = (lib: Library, parent: string | null) => lib.folders.filter((f) => f.parent === parent && f.assets)

/** フォルダなしと、項目を入れられるフォルダを、親の次に子が来る順に並べる。 */
export function allPlaces(lib: Library): Place[] {
  const under = (parent: string | null): Place[] =>
    inside(lib, parent)
      .toSorted(byName)
      .flatMap((f) => [{ folder: f.id }, ...under(f.id)])
  return [ROOT, ...under(null)]
}

const SEP = /[/／]/

/** 「フォルダ / フォルダ / …」の形で比べられるよう、表記と区切りの空白をそろえる。 */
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

/** 名前の並びのうち、すでにあるフォルダの部分と、作る名前。at がなければライブラリの直下から作る。 */
export function resolvePath(lib: Library, path: string[]): { at?: Place; rest: string[] } {
  let at: Place | undefined
  for (const [k, name] of path.entries()) {
    const f = inside(lib, at?.folder ?? null).find((x) => same(x.name, name))
    if (!f) return { at, rest: path.slice(k) }
    at = { folder: f.id }
  }
  return { at, rest: [] }
}
