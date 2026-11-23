import { coverPage } from '../../components/media/WebPage/layer'

/** popover="manual" の要素を、DOM の位置はそのままで top layer に出す。ref に渡す。 */
export function raise(el: HTMLElement) {
  coverPage(el)
  queueMicrotask(() => {
    if (el.isConnected && !el.matches(':popover-open')) el.showPopover()
  })
}
