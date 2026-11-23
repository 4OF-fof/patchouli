import type { JSX } from '@solidjs/web'
import styles from './JustifiedRow.module.css'

export interface JustifiedRowProps {
  height: number
  gap?: number
  singleLine?: boolean
  children?: JSX.Element
}

export function JustifiedRow(props: JustifiedRowProps) {
  return (
    <div
      class={styles.root}
      data-one={props.singleLine}
      style={{ '--hh': `calc(${props.height}px * var(--card-scale, 1))`, '--gap': `${props.gap ?? 8}px` }}
    >
      {props.children}
    </div>
  )
}
