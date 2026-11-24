import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import styles from './Row.module.css'

export interface RowProps {
  name: JSX.Element
  help?: JSX.Element
  /** 前の行に従う行。左に線を引いて字下げする */
  sub?: boolean
  children?: JSX.Element
}

/** 設定の 1 行。左に名前と説明、右に操作を置く。 */
export function Row(props: RowProps) {
  return (
    <div class={[styles.row, { [styles.sub]: !!props.sub }]}>
      <div class={styles.what}>
        <span class={styles.name}>{props.name}</span>
        <Show when={props.help}>
          <span class={styles.help}>{props.help}</span>
        </Show>
      </div>
      <Show when={props.children}>
        <div class={styles.control}>{props.children}</div>
      </Show>
    </div>
  )
}

/** 行のまとまりの見出し。 */
export function Heading(props: { children: JSX.Element }) {
  return <h2 class={styles.heading}>{props.children}</h2>
}
