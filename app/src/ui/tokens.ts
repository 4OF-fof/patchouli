/** CSS の時間を ms の数にする。本番のビルドは 200ms を .2s に縮めるので、単位を見て読む。 */
export function ms(value: string) {
  const v = value.trim()
  const n = Number.parseFloat(v)
  if (!Number.isFinite(n)) return 0
  return v.endsWith('ms') || !v.endsWith('s') ? n : n * 1000
}

/** 待ち時間と動きの長さのトークン（`--delay-tooltip`・`--dur-out` など）を ms の数で読む。 */
export function delayOf(el: Element, name: `--delay-${string}` | `--dur${string}`) {
  return ms(getComputedStyle(el).getPropertyValue(name))
}
