import { createEffect } from 'solid-js'
import { type Frames, animate, linger, reverse, timing } from '@patchouli/motion'
import { isHTMLElement } from '@patchouli/ui'

const ITEM = ':scope > [data-tab]'

const itemsOf = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>(ITEM)]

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
  const frames: Frames = {
    [s.min]: ['0px', '0px'],
    [s.max]: ['0px', size],
    [s.margin]: [m.shut, m.open],
    opacity: [0, 1],
  }
  return animate(el, back ? reverse(frames) : frames, timing(el))
}

const enter = (el: HTMLElement, axis: 'x' | 'y') => {
  el.style.overflow = 'hidden'
  void grow(el, axis).finished.then(() => el.style.removeProperty('overflow'))
}

const leave = (list: HTMLElement, face: HTMLElement, before: Node | null, axis: 'x' | 'y') => {
  for (const r of face.querySelectorAll('[role]')) r.removeAttribute('role')
  face.style.transform = ''
  face.style.overflow = 'hidden'
  linger(face, { parent: list, before, drop: ['data-tab', 'data-drop', 'data-dragged', 'data-lifted'] }, (el) =>
    grow(el, axis, true),
  )
}

/**
 * タブの列で、開いたタブを大きさ 0 から広げ、閉じたタブは閉じる前の姿を縮めて消す。axis は並びの向き。
 * タブは For keyed={false} で並べ、要素とタブが対応しないので、key（なければ id）の増減から決める。
 */
export function animateTabs(
  list: () => HTMLElement,
  tabs: () => readonly { id: number; key?: number }[],
  axis: 'x' | 'y',
) {
  /** 画面に出ている並び */
  let shown: readonly number[] | undefined
  createEffect(
    () => {
      const next = tabs().map((t) => t.key ?? t.id)
      const prev = shown ?? next
      // ワークスペースを切り替えて並びがすべて入れ替わったときは動かさない。空の列に開いたタブと、最後のタブを閉じたときは動かす
      const still = prev.length > 0 && next.length > 0 && !prev.some((id) => next.includes(id))
      const faces = new Map<number, HTMLElement>()
      // 画面はこの計算のあとで変わるので、閉じるタブの姿はここで写す
      if (!still && prev.some((id) => !next.includes(id))) {
        const items = itemsOf(list())
        prev.forEach((id, i) => {
          const face = next.includes(id) ? undefined : items[i]?.cloneNode(true)
          if (isHTMLElement(face)) faces.set(id, face)
        })
      }
      return { next, prev, still, faces }
    },
    ({ next, prev, still, faces }) => {
      shown = next
      if (still || (!faces.size && next.every((id) => prev.includes(id)))) return
      const el = list()
      const items = itemsOf(el)
      prev.forEach((id, i) => {
        const face = faces.get(id)
        if (!face) return
        const after = prev.slice(i + 1).find((x) => next.includes(x))
        const before = after === undefined ? (items.at(-1)?.nextSibling ?? null) : (items[next.indexOf(after)] ?? null)
        leave(el, face, before, axis)
      })
      next.forEach((id, i) => {
        const item = items[i]
        if (item && !prev.includes(id)) enter(item, axis)
      })
    },
  )
}
