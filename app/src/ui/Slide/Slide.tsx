import { Show, createEffect, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import styles from './Slide.module.css'

// 動きを減らす設定では animationend が来ないので、すぐに出し入れする
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export interface SlideProps {
  open: boolean
  /** 出てくる側の端 */
  from: 'left' | 'right'
  children: JSX.Element
}

/** 開け閉めで、端から滑らせて出し入れする列。幅を広げながら中身を押し出し、横の page を寄せる。描き始めは動かさない。 */
export function Slide(props: SlideProps) {
  let last = untrack(() => props.open)
  const [shown, setShown] = createSignal(last)
  const [moving, setMoving] = createSignal<'in' | 'out'>()
  createEffect(
    () => props.open,
    (open) => {
      if (open === last) return
      last = open
      if (still()) {
        setMoving(undefined)
        setShown(open)
      } else if (open) {
        setShown(true)
        setMoving('in')
      } else setMoving('out')
    },
  )
  return (
    <Show when={shown()}>
      <div
        class={styles.root}
        data-from={props.from}
        data-moving={moving()}
        inert={moving() === 'out'}
        onAnimationEnd={(e) => {
          if (e.target !== e.currentTarget) return
          if (moving() === 'out') setShown(false)
          setMoving(undefined)
        }}
      >
        {props.children}
      </div>
    </Show>
  )
}
