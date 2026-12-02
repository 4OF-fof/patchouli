import { isElement, isHTMLElement } from './dom'
import { eachHost } from './host'

/*
 * top layer はあとから出たものが上に重なる。data-on-top を付けた popover は、ほかの要素が top layer に出たら出し直して上に重ねる。
 * 値は ORDER の名前で、後ろのものほど上に重ねる。
 */
const ORDER = ['toast', 'tooltip'] as const

export type OnTopRank = (typeof ORDER)[number]

/** data-on-top に渡す値 */
export const onTop = (rank: OnTopRank) => rank

const rankOf = (el: HTMLElement) => ORDER.findIndex((r) => r === el.dataset.onTop)

/** rank が above より上のものを出し直す */
const restack = (doc: Document, above: number) => {
  const list = [...doc.querySelectorAll('[data-on-top]:popover-open')]
    .filter(isHTMLElement)
    .filter((el) => rankOf(el) > above)
    .toSorted((a, b) => rankOf(a) - rankOf(b))
  for (const el of list) {
    el.hidePopover()
    el.showPopover()
  }
}

eachHost(({ doc }) => {
  const onToggle = (e: Event) => {
    const t = e.target
    // 出し直したときは、開いていたものがまた開いたという知らせになる
    if ('oldState' in e && e.oldState === 'open') return
    if (!isElement(t) || !t.matches(':popover-open, dialog:modal')) return
    const own = t.closest('[data-on-top]')
    restack(doc, isHTMLElement(own) ? rankOf(own) : -1)
  }
  const onFullscreen = () => {
    if (doc.fullscreenElement) restack(doc, -1)
  }
  doc.addEventListener('toggle', onToggle, true)
  doc.addEventListener('fullscreenchange', onFullscreen)
  return () => {
    doc.removeEventListener('toggle', onToggle, true)
    doc.removeEventListener('fullscreenchange', onFullscreen)
  }
})
