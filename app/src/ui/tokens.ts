/** 待ち時間のトークン（`--delay-tooltip` など）を ms の数で読む。 */
export function delayOf(el: Element, name: `--delay-${string}`) {
  return Number.parseFloat(getComputedStyle(el).getPropertyValue(name)) || 0
}
