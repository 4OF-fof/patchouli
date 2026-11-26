import { Show, createEffect, createSignal, onCleanup, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { type Reflow, reflow } from '../reflow'
import { ms } from '../tokens'
import styles from './Slide.module.css'

export interface SlideProps {
  open: boolean
  /** 出てくる側の端 */
  from: 'left' | 'right'
  children: JSX.Element
}

/**
 * 開け閉めで、端から滑らせて出し入れする列。幅を広げながら中身を押し出し、横の page を寄せる。描き始めは動かさない。
 * 横の page の一覧は毎フレーム並べ直さず、開け閉めのあとの幅で 1 回だけ並べ直して、要素を前の位置から動かす（reflow）。
 * 動いている途中で逆にすると、その位置から戻す。
 */
export function Slide(props: SlideProps) {
  let last = untrack(() => props.open)
  const [shown, setShown] = createSignal(last)
  const [closing, setClosing] = createSignal(false)
  let box: HTMLDivElement | undefined
  let entering = false
  let run: { a: Animation; r: Reflow } | undefined

  const stop = () => {
    if (!run) return
    run.a.cancel()
    run.r.end()
    run = undefined
  }
  onCleanup(stop)

  const slide = (open: boolean) => {
    const el = box
    if (!el) return
    const win = el.ownerDocument.defaultView
    // 動きを減らす設定では、すぐに出し入れする
    if (!win || win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      stop()
      el.style.removeProperty('width')
      if (!open) setShown(false)
      setClosing(false)
      return
    }
    // 途中で逆にしたときに備えて、止める前に見えている幅と一覧の位置を測る
    const r = reflow([...(el.parentElement?.children ?? [])].filter((c) => c !== el))
    const from = el.getBoundingClientRect().width
    stop()
    el.style.removeProperty('width')
    const full = el.offsetWidth
    const to = open ? full : 0
    el.style.width = `${to}px`
    r.measure()
    el.style.removeProperty('width')
    const css = win.getComputedStyle(el)
    const timing = {
      duration: full ? (ms(css.getPropertyValue('--dur')) * Math.abs(to - from)) / full : 0,
      easing: css.getPropertyValue('--ease') || 'ease',
    }
    const a = el.animate([{ width: `${from}px` }, { width: `${to}px` }], { ...timing, fill: 'both' })
    r.play(timing, a)
    run = { a, r }
    a.onfinish = () => {
      if (run?.a !== a) return
      run = undefined
      r.end()
      if (last) a.cancel()
      else setShown(false)
      setClosing(false)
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
