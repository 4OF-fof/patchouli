import { createSignal, onCleanup } from 'solid-js'
import { delayOf } from '../../ui/tokens'

export interface InfoAt {
  id: string
  anchor: HTMLElement
}

export interface InfoTarget extends InfoAt {
  /** 中を操作し始めたか、I キーで開いた。カーソルが離れても閉じない */
  held: boolean
  /** I キーで開いた。中にフォーカスを移す */
  focus: boolean
}

/** 項目の情報のポップオーバーの開閉。カーソルを合わせて開き、離れて閉じる。I キーでも開閉する。 */
export function createInfo() {
  const [target, setTarget] = createSignal<InfoTarget>()
  let hovered: InfoAt | undefined
  let opening = 0
  let closing = 0
  const stop = () => {
    clearTimeout(opening)
    clearTimeout(closing)
  }
  onCleanup(stop)
  const close = () => {
    stop()
    setTarget(undefined)
  }
  const leave = (el: Element) => {
    clearTimeout(opening)
    if (!target() || target()?.held) return
    clearTimeout(closing)
    closing = window.setTimeout(close, delayOf(el, '--delay-hover-close'))
  }
  return {
    target,
    close,
    /** 項目にカーソルを合わせたとき */
    enter: (at: InfoAt) => {
      hovered = at
      const t = target()
      if (t?.held) return
      clearTimeout(closing)
      if (t?.id === at.id) return
      clearTimeout(opening)
      opening = window.setTimeout(
        () => setTarget({ ...at, held: false, focus: false }),
        delayOf(at.anchor, '--delay-hover-open'),
      )
    },
    /** 項目から離れたとき */
    exit: (id: string, el: Element) => {
      if (hovered?.id === id) hovered = undefined
      leave(el)
    },
    /** ポップオーバーにカーソルを移したとき */
    stay: () => clearTimeout(closing),
    leave,
    /** 項目のカードが作り直されたとき */
    move: (anchor: HTMLElement) => {
      const t = target()
      if (t) setTarget({ ...t, anchor, focus: false })
    },
    hold: () => {
      const t = target()
      if (!t || t.held) return
      stop()
      setTarget({ ...t, held: true })
    },
    /** I キー。focused がなければ、カーソルを合わせている項目の情報を開閉する */
    toggle: (focused?: InfoAt) => {
      const at = focused ?? hovered
      stop()
      if (!at || target()?.id === at.id) return close()
      setTarget({ ...at, held: true, focus: true })
    },
  }
}

export type Info = ReturnType<typeof createInfo>
