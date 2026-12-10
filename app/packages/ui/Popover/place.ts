export type Side = 'top' | 'bottom' | 'left' | 'right'
export type Align = 'start' | 'center' | 'end'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface PlaceOptions {
  side?: Side
  align?: Align
  gap?: number
}

const MARGIN = 8

const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }

/** target の side 側に size の箱を置く位置。入らないときは反対側に出し、窓の内側に寄せる。 */
export function place(
  size: { width: number; height: number },
  target: Box,
  view: { width: number; height: number },
  o: PlaceOptions = {},
) {
  const side = o.side ?? 'bottom'
  const align = o.align ?? 'start'
  const gap = o.gap ?? 4
  const vertical = side === 'top' || side === 'bottom'
  const main = vertical ? size.height : size.width
  const limit = vertical ? view.height : view.width
  const start = vertical ? target.y : target.x
  const end = start + (vertical ? target.height : target.width)

  const at = (s: Side) => (s === 'bottom' || s === 'right' ? end + gap : start - gap - main)
  const fits = (s: Side) => {
    const p = at(s)
    return p >= MARGIN && p + main <= limit - MARGIN
  }
  const room = (s: Side) => (s === 'bottom' || s === 'right' ? limit - end : start)
  const chosen = fits(side) || (!fits(OPPOSITE[side]) && room(side) >= room(OPPOSITE[side])) ? side : OPPOSITE[side]
  const mainPos = clamp(at(chosen), MARGIN, limit - main - MARGIN)

  const cross = vertical ? size.width : size.height
  const crossLimit = vertical ? view.width : view.height
  const crossStart = vertical ? target.x : target.y
  const crossLength = vertical ? target.width : target.height
  const crossPos = clamp(
    align === 'start'
      ? crossStart
      : align === 'end'
        ? crossStart + crossLength - cross
        : crossStart + (crossLength - cross) / 2,
    MARGIN,
    crossLimit - cross - MARGIN,
  )

  return vertical ? { left: crossPos, top: mainPos, side: chosen } : { left: mainPos, top: crossPos, side: chosen }
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max))
