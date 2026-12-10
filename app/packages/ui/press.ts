/*
 * マウスで押したボタンは、押し終わったらフォーカスを手放す。
 * ブラウザは押したボタンにフォーカスを残し、そのあと別のキーを押しただけでもフォーカスの線を出す。
 * 重ねたものを閉じて押したボタンにフォーカスを戻したときも、キーで閉じていれば線を出す。
 * 押したあとのキーを自分で使うもの（入力欄・スライダー・一覧の行・メニューの項目）は手放さない。
 */
import { isElement } from './dom'
import { eachHost } from './host'

const PRESSABLE =
  'button, a[href], summary, select, input:is([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"])'
const KEEPS = '[role^="menuitem"], [role="option"], [role="treeitem"], [role="row"]'
/** 手放したフォーカスを受ける入れ物。重ねたものの中で手放したときに、続くキーを下の画面に渡さない */
const HOLDER = '[popover][tabindex="-1"]:popover-open, [role="dialog"][tabindex="-1"], div[tabindex="-1"]:not([role])'

/** 押している要素 */
let pressed: HTMLElement | undefined
/** 最後に押して、フォーカスを手放した要素 */
let rested: HTMLElement | undefined

const pressableOf = (t: EventTarget | null) => {
  if (!isElement(t)) return undefined
  const el = t.closest<HTMLElement>(PRESSABLE) ?? t.closest('label')?.control
  return el?.matches(PRESSABLE) && !el.matches(KEEPS) ? el : undefined
}

/** 押している要素にフォーカスがあれば手放す。click の処理がほかの要素に移したフォーカスには触らない */
function settle() {
  const el = pressed
  pressed = undefined
  const doc = el?.ownerDocument
  if (!el || doc?.activeElement !== el) return
  el.parentElement?.closest<HTMLElement>(HOLDER)?.focus({ preventScroll: true })
  if (doc.activeElement === el) el.blur()
  rested = el
}

eachHost(({ win }) => {
  const down = (e: PointerEvent) => {
    pressed = pressableOf(e.target)
    rested = undefined
  }
  const focus = (e: FocusEvent) => {
    if (e.target !== pressed) pressed = undefined
    rested = undefined
  }
  // click は pointerup のあとに届くので、その処理を終えてから手放す
  const up = () => {
    if (pressed) win.setTimeout(settle)
  }
  const ends = ['pointerup', 'pointercancel', 'click', 'dragend'] as const
  win.addEventListener('pointerdown', down, true)
  win.addEventListener('focusin', focus, true)
  for (const type of ends) win.addEventListener(type, up, true)
  return () => {
    win.removeEventListener('pointerdown', down, true)
    win.removeEventListener('focusin', focus, true)
    for (const type of ends) win.removeEventListener(type, up, true)
  }
})

/** 重ねたものを開く直前に呼び、閉じたときにフォーカスを戻す要素を返す。マウスで押して開いたときは、押したボタンには戻さない。 */
export function openerOf(doc: Document) {
  settle()
  return doc.activeElement
}

/** 矢印キーなどの起点にする要素。フォーカスのある要素か、マウスで押してフォーカスを手放したばかりの要素。 */
export function currentOf(doc: Document): Element | null {
  return rested?.isConnected && rested.ownerDocument === doc ? rested : doc.activeElement
}
