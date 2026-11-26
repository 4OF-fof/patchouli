import { flush } from 'solid-js'
import { ms } from '../../ui/tokens'

const ID = 'tidy-row'

interface Box {
  h: number
  mt: number
  mb: number
  pt: number
  pb: number
}

const NONE: Box = { h: 0, mt: 0, mb: 0, pt: 0, pb: 0 }

const boxOf = (el: HTMLElement): Box => {
  const css = getComputedStyle(el)
  const px = (v: string) => Number.parseFloat(v) || 0
  return {
    h: el.getBoundingClientRect().height,
    mt: px(css.marginTop),
    mb: px(css.marginBottom),
    pt: px(css.paddingTop),
    pb: px(css.paddingBottom),
  }
}

const frame = (b: Box): Keyframe => ({
  boxSizing: 'border-box',
  overflow: 'hidden',
  height: `${b.h}px`,
  marginTop: `${b.mt}px`,
  marginBottom: `${b.mb}px`,
  paddingTop: `${b.pt}px`,
  paddingBottom: `${b.pb}px`,
})

const rowsOf = (grid: HTMLElement) =>
  new Map([...grid.querySelectorAll<HTMLElement>(':scope > [data-row]')].map((el) => [el.dataset.row!, el]))

/**
 * 表の行を書き換え、行の高さの変化を動かす。展開する行と畳む行は前の高さから伸び縮みさせ、
 * 表から外れた行は元の位置に残して縮めながら消し、表に戻った行は高さ 0 から広げる。
 * 動いている途中で書き換えたときは、その高さから続ける。
 */
export function morph(grid: HTMLElement | undefined, change: () => void) {
  const win = grid?.ownerDocument.defaultView
  if (!grid?.isConnected || !win || win.matchMedia('(prefers-reduced-motion: reduce)').matches) return change()
  const css = win.getComputedStyle(grid)
  const timing = {
    duration: ms(css.getPropertyValue('--dur')),
    easing: css.getPropertyValue('--ease').trim() || 'ease',
  }
  const before = rowsOf(grid)
  const boxes = new Map([...before].map(([k, el]) => [k, boxOf(el)]))
  for (const el of before.values()) for (const a of el.getAnimations()) if (a.id === ID) a.cancel()
  change()
  flush()
  if (!grid.isConnected) return
  const after = rowsOf(grid)
  const order = [...before.keys()]
  order.forEach((k, i) => {
    const el = before.get(k)!
    if (after.has(k) || el.isConnected) return
    const next = order
      .slice(i + 1)
      .map((x) => after.get(x))
      .find((x) => x?.isConnected)
    // Solid が外した行を、消える動きのあいだだけ元の位置に戻す
    el.removeAttribute('data-row')
    el.setAttribute('aria-hidden', 'true')
    el.inert = true
    grid.insertBefore(el, next ?? null)
    const a = el.animate(
      [
        { ...frame(boxes.get(k)!), opacity: 1 },
        { ...frame(NONE), opacity: 0 },
      ],
      {
        ...timing,
        fill: 'forwards',
      },
    )
    a.onfinish = () => el.remove()
  })
  for (const [k, el] of after) {
    if (before.get(k) === el) continue
    const from = boxes.get(k)
    const to = boxOf(el)
    const start = from ? frame(from) : { ...frame(NONE), opacity: 0 }
    if (from && Math.abs(from.h - to.h) < 0.5 && from.mt === to.mt && from.mb === to.mb) continue
    el.animate([start, { ...frame(to), opacity: 1 }], { ...timing, id: ID })
  }
}
