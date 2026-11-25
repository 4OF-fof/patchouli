/** 待ち時間と動きの長さのトークン（`--delay-tooltip`・`--dur-out` など）を ms の数で読む。 */
export function delayOf(el: Element, name: `--delay-${string}` | `--dur-${string}`) {
  return Number.parseFloat(getComputedStyle(el).getPropertyValue(name)) || 0
}
