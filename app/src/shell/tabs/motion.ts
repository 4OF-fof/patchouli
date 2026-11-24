import { createEffect } from 'solid-js'

const ITEM = ':scope > [data-tab]'

const still = (el: Element) =>
  el.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches ?? true

const timing = (el: Element): KeyframeAnimationOptions => {
  const s = getComputedStyle(el)
  return { duration: parseFloat(s.getPropertyValue('--dur')) || 200, easing: s.getPropertyValue('--ease').trim() }
}

/** 幅 0 のときの右の余白。列の gap の分を詰めて、隣のタブとの間も 0 にする */
const shut = (el: HTMLElement) => {
  const m = parseFloat(getComputedStyle(el).marginRight) || 0
  const gap = el.parentElement ? parseFloat(getComputedStyle(el.parentElement).columnGap) || 0 : 0
  return { open: `${m}px`, shut: `${m - gap}px` }
}

const enter = (el: HTMLElement) => {
  const width = `${el.getBoundingClientRect().width}px`
  const m = shut(el)
  el.style.overflow = 'hidden'
  const a = el.animate(
    [
      { minWidth: '0px', maxWidth: '0px', marginRight: m.shut, opacity: 0 },
      { minWidth: '0px', maxWidth: width, marginRight: m.open, opacity: 1 },
    ],
    timing(el),
  )
  const done = () => el.style.removeProperty('overflow')
  void a.finished.then(done, done)
}

const leave = (list: HTMLElement, face: HTMLElement, before: Node | null) => {
  for (const k of ['data-tab', 'data-drop', 'data-dragged', 'data-lifted']) face.removeAttribute(k)
  for (const r of face.querySelectorAll('[role]')) r.removeAttribute('role')
  face.setAttribute('aria-hidden', 'true')
  face.inert = true
  face.style.transform = ''
  face.style.overflow = 'hidden'
  face.style.pointerEvents = 'none'
  list.insertBefore(face, before)
  const width = `${face.getBoundingClientRect().width}px`
  const m = shut(face)
  const a = face.animate(
    [
      { minWidth: '0px', maxWidth: width, marginRight: m.open, opacity: 1 },
      { minWidth: '0px', maxWidth: '0px', marginRight: m.shut, opacity: 0 },
    ],
    timing(face),
  )
  const done = () => face.remove()
  void a.finished.then(done, done)
}

/**
 * タブの列で、開いたタブを幅 0 から広げ、閉じたタブは閉じる前の姿を縮めて消す。
 * タブは For keyed={false} で並べ、要素とタブが対応しないので、id の増減から決める。閉じたタブの姿は変わるたびに写しておく。
 */
export function animateTabs(list: () => HTMLElement, tabs: () => readonly { id: number }[], current: () => number) {
  let ids: number[] = []
  let faces = new Map<number, HTMLElement>()
  createEffect(
    () => ({ next: tabs().map((t) => t.id), tabs: tabs(), current: current() }),
    ({ next }) => {
      const el = list()
      const items = [...el.querySelectorAll<HTMLElement>(ITEM)]
      const prev = ids
      // ワークスペースを切り替えて、並びがすべて入れ替わったときは動かさない
      if (!still(el) && prev.some((id) => next.includes(id))) {
        prev.forEach((id, i) => {
          const face = faces.get(id)
          if (next.includes(id) || !face) return
          const after = prev.slice(i + 1).find((x) => next.includes(x))
          const before =
            after === undefined ? (items.at(-1)?.nextSibling ?? null) : (items[next.indexOf(after)] ?? null)
          leave(el, face, before)
        })
        next.forEach((id, i) => {
          const item = items[i]
          if (item && !prev.includes(id)) enter(item)
        })
      }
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
