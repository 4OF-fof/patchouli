import { Show, omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconName } from '../../components/base/Icon/Icon'
import styles from './Button.module.css'

export interface ButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary は 1 つの領域に 1 つだけ置く */
  variant?: 'primary' | 'outline' | 'quiet' | 'danger'
  /** sm は帯の中に置く */
  size?: 'md' | 'sm'
  icon?: IconName
}

export function Button(props: ButtonProps) {
  const rest = omit(props, 'variant', 'size', 'icon', 'class', 'children', 'type')
  return (
    <button
      type={props.type ?? 'button'}
      {...rest}
      class={[styles.root, styles[props.variant ?? 'outline'], { [styles.sm]: props.size === 'sm' }, props.class]}
    >
      <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
      {props.children}
    </button>
  )
}
