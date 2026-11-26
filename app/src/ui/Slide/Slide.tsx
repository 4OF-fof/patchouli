import { Show, createEffect, createSignal, onCleanup, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import styles from './Slide.module.css'

export interface SlideProps {
  open: boolean
  /** 出てくる側の端 */
  from: 'left' | 'right'
  children: JSX.Element
}

const FROZEN = ['flex', 'box-sizing', 'width', 'isolation'] as const

/** 横に並ぶ要素の幅をいまの幅で止める。重ねたときに上に描けるよう、それぞれを重なりの単位にする。戻り値の関数で戻す。 */
function freeze(box: HTMLElement) {
  const win = box.ownerDocument.defaultView
  const items = [...(box.parentElement?.children ?? [])].filter(
    (c): c is HTMLElement =>
      c !== box &&
      'style' in c &&
      !!win &&
      !['absolute', 'fixed'].includes(win.getComputedStyle(c).position) &&
      win.getComputedStyle(c).display !== 'none',
  )
  const saved = items.map((c) =>
    FROZEN.map((p) => [p, c.style.getPropertyValue(p), c.style.getPropertyPriority(p)] as const),
  )
  const widths = items.map((c) => c.getBoundingClientRect().width)
  items.forEach((c, i) => {
    c.style.setProperty('flex', 'none')
    c.style.setProperty('box-sizing', 'border-box')
    c.style.setProperty('width', `${widths[i]}px`)
    c.style.setProperty('isolation', 'isolate')
  })
  return () =>
    items.forEach((c, i) => {
      for (const [p, v, pr] of saved[i]) c.style.setProperty(p, v, pr)
    })
}

/**
 * 開け閉めで、端から滑らせて出し入れする列。描き始めは動かさない。
 * 横の page の幅を毎フレーム変えると中身が並び直してがたつくので、動いているあいだは横の要素の幅を止め、並べ直すのは 1 回だけにする。
 * 左の列は横の要素をそのまま押し出して出し入れし、右の列は横の要素に重ねて広げ、重ねたまま縮める。
 */
export function Slide(props: SlideProps) {
  let last = untrack(() => props.open)
  const [shown, setShown] = createSignal(last)
  const [closing, setClosing] = createSignal(false)
  let box: HTMLDivElement | undefined
  let entering = false
  let run: Animation | undefined
  let thaw: (() => void) | undefined

  const settle = () => {
    thaw?.()
    thaw = undefined
    run = undefined
    if (box) delete box.dataset.over
  }
  onCleanup(settle)

  const slide = (open: boolean) => {
    const el = box
    if (!el) return
    if (run) {
      run.reverse()
      return
    }
    // 閉じ終えて外す前に開き直したときは、幅 0 に留めていたものを外す
    for (const a of el.getAnimations()) a.cancel()
    const win = el.ownerDocument.defaultView
    // 動きを減らす設定では、すぐに出し入れする
    if (!win || win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.style.removeProperty('width')
      if (!open) setShown(false)
      setClosing(false)
      return
    }
    const over = props.from === 'right'
    // 横の要素は、開くときも閉じるときも列を閉じたときの幅で止める。閉じるときは動き始めに並べ直し、空いたところを空けたままにしない
    el.style.width = '0px'
    thaw = freeze(el)
    el.style.removeProperty('width')
    const w = el.offsetWidth
    if (over) el.dataset.over = ''
    const shut: Keyframe = over ? { width: '0px', marginLeft: '0px' } : { width: '0px' }
    const full: Keyframe = over ? { width: `${w}px`, marginLeft: `${-w}px` } : { width: `${w}px` }
    const css = win.getComputedStyle(el)
    const a = el.animate(open ? [shut, full] : [full, shut], {
      duration: Number.parseFloat(css.getPropertyValue('--dur')) || 0,
      easing: css.getPropertyValue('--ease') || 'ease',
      fill: 'both',
    })
    run = a
    a.onfinish = () => {
      if (run !== a) return
      if (last) a.cancel()
      else setShown(false)
      setClosing(false)
      settle()
    }
  }

  createEffect(
    () => props.open,
    (open) => {
      if (open === last) return
      last = open
      setClosing(!open)
      if (open && !untrack(shown)) {
        entering = true
        setShown(true)
      } else slide(open)
    },
  )
  return (
    <Show when={shown()}>
      <div
        ref={(el) => {
          box = el
          if (!entering) return
          entering = false
          // 中に入れてから幅を測って動かす。それまでは幅 0 にしておき、広がった姿を一瞬も見せない
          el.style.width = '0px'
          queueMicrotask(() => slide(true))
        }}
        class={styles.root}
        data-from={props.from}
        inert={closing()}
      >
        {props.children}
      </div>
    </Show>
  )
}
