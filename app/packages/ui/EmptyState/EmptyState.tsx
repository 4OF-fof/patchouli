import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconName } from '../Icon/Icon'
import styles from './EmptyState.module.css'

export interface EmptyStateProps {
  icon?: IconName
  /** 何がないかを「プロジェクトはまだありません」のように 1 文で書く */
  text: string
  /** 作成などの Button を 1 つ。絞り込みの解除は面なしのボタンにする */
  action?: JSX.Element
  class?: string
  ref?: (el: HTMLDivElement) => void
}

export function EmptyState(props: EmptyStateProps) {
  return (
    <div ref={(el) => props.ref?.(el)} class={[styles.root, props.class]}>
      <Show when={props.icon}>{(name) => <Icon name={name()} size={32} class={styles.icon} />}</Show>
      <p class={styles.text}>{props.text}</p>
      <Show when={props.action}>
        <div class={styles.action}>{props.action}</div>
      </Show>
    </div>
  )
}
