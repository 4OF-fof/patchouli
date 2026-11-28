import { flush } from 'solid-js'
import { ms } from '@patchouli/motion'

const ID = 'tidy-row'

interface Box {
  h: number
  mt: number
  mb: number
  pt: number
  pb: number
}

interface Look {
  bg: string
  outline: string
  offset: string
}

const NONE: Box = { h: 0, mt: 0, mb: 0, pt: 0, pb: 0 }

const px = (v: string) => Number.parseFloat(v) || 0

const boxOf = (el: HTMLElement): Box => {
  const css = getComputedStyle(el)
  return {
    h: el.getBoundingClientRect().height,
    mt: px(css.marginTop),
    mb: px(css.marginBottom),
    pt: px(css.paddingTop),
    pb: px(css.paddingBottom),
  }
}

const lookOf = (el: HTMLElement): Look => {
  const css = getComputedStyle(el)
  const none = css.outlineStyle === 'none'
  return {
    bg: css.backgroundColor,
    outline: none ? '0px solid transparent' : `${css.outlineWidth} ${css.outlineStyle} ${css.outlineColor}`,
    offset: css.outlineOffset,
  }
}

// 横は行の外へはみ出す枠線や背景を残し、縦だけ切る
const frame = (b: Box): Keyframe => ({
  boxSizing: 'border-box',
  overflowX: 'visible',
  overflowY: 'clip',
  height: `${b.h}px`,
  marginTop: `${b.mt}px`,
  marginBottom: `${b.mb}px`,
  paddingTop: `${b.pt}px`,
  paddingBottom: `${b.pb}px`,
})

const look = (l: Look): Keyframe => ({ backgroundColor: l.bg, outline: l.outline, outlineOffset: l.offset })

const same = (a: Box, b: Box) => Math.abs(a.h - b.h) < 0.5 && a.mt === b.mt && a.mb === b.mb

const rowsOf = (grid: HTMLElement) =>
  new Map([...grid.querySelectorAll<HTMLElement>(':scope > [data-row]')].map((el) => [el.dataset.row!, el]))

const timingOf = (grid: HTMLElement) => {
  const css = getComputedStyle(grid)
  return {
    duration: ms(css.getPropertyValue('--dur')),
    easing: css.getPropertyValue('--ease').trim() || 'ease',
    id: ID,
  }
}

const near = (keys: string[], a: string, b: string) => {
  const i = keys.indexOf(a)
  const j = keys.indexOf(b)
  return i >= 0 && j >= 0 && Math.abs(i - j) === 1
}

const calm = (grid: HTMLElement | undefined) =>
  !grid?.isConnected || !!grid.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches

/** スクロールする枠の見えている所にかかるか */
const seen = (port: HTMLElement, ...rs: (DOMRect | undefined)[]) => {
  const p = port.getBoundingClientRect()
  return rs.some((r) => r && r.bottom > p.top && r.top < p.bottom)
}

/** 重ねている前の中身を外す。動きの途中で次の動きを始めるときは、先に外してから測る */
const fades = new WeakMap<HTMLElement, () => void>()

/**
 * 行を作り直したとき、前の行の中身を新しい行に重ねて消しながら、新しい行の中身を出す。
 * 前の行の背景と枠線は新しい行の側で移すので、重ねるものからは外す。
 */
function crossfade(el: HTMLElement, old: HTMLElement, at: DOMRect, timing: KeyframeAnimationOptions) {
  for (const a of old.getAnimations({ subtree: true })) if (a.id === ID) a.cancel()
  fades.get(old)?.()
  old.removeAttribute('data-row')
  old.setAttribute('aria-hidden', 'true')
  old.inert = true
  const r = el.getBoundingClientRect()
  const position = el.style.position
  if (getComputedStyle(el).position === 'static') el.style.position = 'relative'
  Object.assign(old.style, {
    position: 'absolute',
    top: '0px',
    left: `${at.left - r.left}px`,
    width: `${at.width}px`,
    height: `${at.height}px`,
    margin: '0',
    background: 'none',
    borderColor: 'transparent',
    outline: 'none',
    pointerEvents: 'none',
  })
  const kids = [...el.children]
  el.append(old)
  for (const k of kids) k.animate([{ opacity: 0 }, { opacity: 1 }], timing)
  let done = false
  const end = () => {
    if (done) return
    done = true
    old.remove()
    el.style.position = position
    fades.delete(el)
  }
  fades.set(el, end)
  old.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: 'forwards' }).onfinish = end
}

/**
 * 表の行を書き換え、行の高さの変化を動かす。同じ項目の行を作り直したときは、その場で高さを変えながら中身を入れ替える。
 * 表から外れた行は元の位置に残して縮めながら消し、表に加わった行は高さ 0 から広げる。
 * swap を渡すと、to の項目の行が from の項目の行を引き継ぐ。承認して次の項目を開くとき、開いた枠をその場に残すのに使う。
 * 動いている途中で書き換えたときは、その高さから続ける。
 * port の見えている所に書き換えの前後どちらでもかからない行は、動かさずにすぐ変える。見えている所の位置は change の中で保つ。
 */
export function morph(
  grid: HTMLElement | undefined,
  port: HTMLElement,
  change: () => void,
  swap?: { from: string; to: string },
) {
  if (!grid || calm(grid)) return change()
  const timing = timingOf(grid)
  const before = rowsOf(grid)
  const boxes = new Map([...before].map(([k, el]) => [k, boxOf(el)]))
  const looks = new Map([...before].map(([k, el]) => [k, lookOf(el)]))
  const rects = new Map([...before].map(([k, el]) => [k, el.getBoundingClientRect()]))
  for (const el of before.values()) {
    fades.get(el)?.()
    for (const a of el.getAnimations({ subtree: true })) if (a.id === ID) a.cancel()
  }
  change()
  flush()
  if (!grid.isConnected) return
  const after = rowsOf(grid)
  // 新しい行ごとの、引き継ぐ前の行
  const from = new Map<string, string>()
  for (const k of after.keys()) if (before.has(k)) from.set(k, k)
  // 離れた行を引き継ぐと枠が飛ぶので、前か後で隣り合っているときだけ引き継ぐ
  if (
    swap &&
    swap.from !== swap.to &&
    before.has(swap.from) &&
    after.has(swap.to) &&
    (near([...before.keys()], swap.from, swap.to) || near([...after.keys()], swap.from, swap.to))
  ) {
    from.delete(swap.from)
    from.set(swap.to, swap.from)
  }
  const heir = new Map([...from].map(([k, p]) => [p, after.get(k)!]))
  const order = [...before.keys()]
  order.forEach((k, i) => {
    const el = before.get(k)!
    if (heir.has(k) || el.isConnected || !seen(port, rects.get(k))) return
    const next = order
      .slice(i + 1)
      .map((x) => heir.get(x))
      .find((x) => x?.isConnected)
    // Solid が外した行を、消える動きのあいだだけ元の位置に戻す
    el.removeAttribute('data-row')
    el.setAttribute('aria-hidden', 'true')
    el.inert = true
    grid.insertBefore(el, next ?? null)
    el.animate(
      [
        { ...frame(boxes.get(k)!), opacity: 1 },
        { ...frame(NONE), opacity: 0 },
      ],
      { ...timing, fill: 'forwards' },
    ).onfinish = () => el.remove()
  })
  for (const [k, el] of after) {
    const p = from.get(k)
    if (!seen(port, el.getBoundingClientRect(), p === undefined ? undefined : rects.get(p))) continue
    const to = boxOf(el)
    if (p === undefined) {
      el.animate(
        [
          { ...frame(NONE), opacity: 0 },
          { ...frame(to), opacity: 1 },
        ],
        timing,
      )
      continue
    }
    const old = before.get(p)!
    const b = boxes.get(p)!
    if (old === el && same(b, to)) continue
    el.animate(
      [
        { ...frame(b), ...look(looks.get(p)!) },
        { ...frame(to), ...look(lookOf(el)) },
      ],
      timing,
    )
    if (old !== el) crossfade(el, old, rects.get(p)!, timing)
  }
}

/** 表に加わった行のうち、port の見えている所にかかるものを高さ 0 から広げる。 */
export function enter(grid: HTMLElement | undefined, port: HTMLElement, keys: string[]) {
  if (!grid || calm(grid) || keys.length === 0) return
  const timing = timingOf(grid)
  const rows = rowsOf(grid)
  for (const k of keys) {
    const el = rows.get(k)
    if (!el || !seen(port, el.getBoundingClientRect())) continue
    el.animate(
      [
        { ...frame(NONE), opacity: 0 },
        { ...frame(boxOf(el)), opacity: 1 },
      ],
      timing,
    )
  }
}
