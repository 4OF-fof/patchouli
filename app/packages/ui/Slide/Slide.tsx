import { Show, createEffect, createSignal, onCleanup, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { type Motion, type Reflow, animate, reduced, reflow, timing } from '@patchouli/motion'
import { onConnected } from '../dom'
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
  let run: { m: Motion; r: Reflow } | undefined

  const stop = () => {
    if (!run) return
    run.m.stop()
    run.r.end()
    run = undefined
  }
  onCleanup(stop)

  const slide = (open: boolean) => {
    const el = box
    if (!el) return
    // 動きを減らす設定では、すぐに出し入れする
    if (reduced(el)) {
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
    const t = timing(el)
    const scaled = { duration: full ? (t.duration * Math.abs(to - from)) / full : 0, easing: t.easing }
    const m = animate(el, { width: [`${from}px`, `${to}px`] }, scaled)
    r.play(scaled, m)
    run = { m, r }
    void m.finished.then((done) => {
      if (!done || run?.m !== m) return
      run = undefined
      r.end()
      if (!last) setShown(false)
      setClosing(false)
    })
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
          onConnected(el, () => slide(true))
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
