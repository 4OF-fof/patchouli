const QUERY = '(prefers-reduced-motion: reduce)'

const queries = new WeakMap<Window, MediaQueryList>()

const windowOf = (target?: Element | Window | null) => {
  if (target === undefined) return typeof window === 'undefined' ? undefined : window
  if (!target) return undefined
  return 'document' in target ? target : (target.ownerDocument.defaultView ?? undefined)
}

/**
 * 動きを減らす設定か。target の属するウィンドウで見る。省くといまのウィンドウで見る。
 * ウィンドウがなければ動かせないので true を返す。
 */
export function reduced(target?: Element | Window | null): boolean {
  const win = windowOf(target)
  if (!win) return true
  if (typeof win.matchMedia !== 'function') return false
  let q = queries.get(win)
  if (!q) {
    q = win.matchMedia(QUERY)
    queries.set(win, q)
  }
  return q.matches
}
