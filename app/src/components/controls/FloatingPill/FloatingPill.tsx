import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Kbd } from '../../base/Kbd/Kbd'
import styles from './FloatingPill.module.css'

export interface FloatingPillProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  kbd?: string
  count?: number
  icon?: boolean
}

export function FloatingPill(props: FloatingPillProps) {
  const rest = omit(props, 'kbd', 'count', 'icon', 'class', 'children')
  return (
    <button type="button" class={[styles.root, props.class]} data-icon={props.icon} {...rest}>
      {props.children}
      {props.count != null && <b class={styles.count}>{props.count}</b>}
      {props.kbd && <Kbd>{props.kbd}</Kbd>}
    </button>
  )
}
