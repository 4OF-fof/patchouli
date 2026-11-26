import { createEffect } from 'solid-js'
import { ms } from '../../ui/tokens'

const ITEM = ':scope > [data-tab]'

const still = (el: Element) =>
  el.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches ?? true

const timing = (el: Element): KeyframeAnimationOptions => {
  const s = getComputedStyle(el)
  return { duration: ms(s.getPropertyValue('--dur')) || 200, easing: s.getPropertyValue('--ease').trim() }
}

/** 並びの向きに縮める寸法と、後ろの余白・列の gap */
const SIDES = {
  x: { min: 'minWidth', max: 'maxWidth', margin: 'marginRight', gap: 'columnGap', size: 'width' },
  y: { min: 'minHeight', max: 'maxHeight', margin: 'marginBottom', gap: 'rowGap', size: 'height' },
} as const

/** 大きさ 0 のときの後ろの余白。列の gap の分を詰めて、隣のタブとの間も 0 にする */
const shut = (el: HTMLElement, axis: 'x' | 'y') => {
  const s = SIDES[axis]
  const m = parseFloat(getComputedStyle(el)[s.margin]) || 0
  const gap = el.parentElement ? parseFloat(getComputedStyle(el.parentElement)[s.gap]) || 0 : 0
  return { open: `${m}px`, shut: `${m - gap}px` }
}

/** 大きさ 0 から size まで広げる動き。back なら逆に縮める */
const grow = (el: HTMLElement, axis: 'x' | 'y', back = false) => {
  const s = SIDES[axis]
  const size = `${el.getBoundingClientRect()[s.size]}px`
  const m = shut(el, axis)
  const frames = [
    { [s.min]: '0px', [s.max]: '0px', [s.margin]: m.shut, opacity: 0 },
    { [s.min]: '0px', [s.max]: size, [s.margin]: m.open, opacity: 1 },
  ]
  return el.animate(back ? frames.toReversed() : frames, timing(el))
}

const enter = (el: HTMLElement, axis: 'x' | 'y') => {
  el.style.overflow = 'hidden'
  const a = grow(el, axis)
  const done = () => el.style.removeProperty('overflow')
  void a.finished.then(done, done)
}

const leave = (list: HTMLElement, face: HTMLElement, before: Node | null, axis: 'x' | 'y') => {
  for (const k of ['data-tab', 'data-drop', 'data-dragged', 'data-lifted']) face.removeAttribute(k)
  for (const r of face.querySelectorAll('[role]')) r.removeAttribute('role')
  face.setAttribute('aria-hidden', 'true')
  face.inert = true
  face.style.transform = ''
  face.style.overflow = 'hidden'
  face.style.pointerEvents = 'none'
  list.insertBefore(face, before)
  const a = grow(face, axis, true)
  const done = () => face.remove()
  void a.finished.then(done, done)
}

/**
 * タブの列で、開いたタブを大きさ 0 から広げ、閉じたタブは閉じる前の姿を縮めて消す。axis は並びの向き。
 * タブは For keyed={false} で並べ、要素とタブが対応しないので、key（なければ id）の増減から決める。閉じたタブの姿は変わるたびに写しておく。
 */
export function animateTabs(
  list: () => HTMLElement,
  tabs: () => readonly { id: number; key?: number }[],
  current: () => number,
  axis: 'x' | 'y',
) {
  let ids: number[] = []
  let faces = new Map<number, HTMLElement>()
  let first = true
  createEffect(
    () => ({ next: tabs().map((t) => t.key ?? t.id), tabs: tabs(), current: current() }),
    ({ next }) => {
      const el = list()
      const items = [...el.querySelectorAll<HTMLElement>(ITEM)]
      const prev = ids
      // 初めて並べたときと、ワークスペースを切り替えて並びがすべて入れ替わったときは動かさない。
      // 空の列に開いたタブと、最後のタブを閉じたときは動かす
      const swapped = prev.length > 0 && next.length > 0 && !prev.some((id) => next.includes(id))
      if (!first && !swapped && !still(el)) {
        prev.forEach((id, i) => {
          const face = faces.get(id)
          if (next.includes(id) || !face) return
          const after = prev.slice(i + 1).find((x) => next.includes(x))
          const before =
            after === undefined ? (items.at(-1)?.nextSibling ?? null) : (items[next.indexOf(after)] ?? null)
          leave(el, face, before, axis)
        })
        next.forEach((id, i) => {
          const item = items[i]
          if (item && !prev.includes(id)) enter(item, axis)
        })
      }
      first = false
      ids = next
      faces = new Map(
        next.flatMap((id, i) => {
          const face = items[i]?.cloneNode(true)
          return face instanceof HTMLElement ? [[id, face] as const] : []
        }),
      )
    },
  )
}
