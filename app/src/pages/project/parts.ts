export function moved<T>(list: T[], i: number, by: number): T[] {
  const next = [...list]
  const [x] = next.splice(i, 1)
  if (x !== undefined) next.splice(i + by, 0, x)
  return next
}

/** 出しているカードの i 枚目を by 枚動かす。隠したカードは、前後のカードとの並びを保つ。 */
export function movedShown<T>(list: T[], shown: (x: T) => boolean, i: number, by: number): T[] {
  const at = list.flatMap((x, k) => (shown(x) ? [k] : []))
  const from = at[i]
  const to = at[i + by]
  return from === undefined || to === undefined ? list : moved(list, from, to - from)
}
