const noop = () => {}

/**
 * el と中の要素の動き（CSS の transition・animation と animate）がすべて終わるのを待つ。くり返し続ける動きは待たない。
 * 動きを減らす設定では動きがないので、すぐに終わる。
 */
export function finished(el: Element): Promise<void> {
  const runs = el.getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
  return Promise.all(runs.map((a) => a.finished.then(noop, noop))).then(noop)
}
