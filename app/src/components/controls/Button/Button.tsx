import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import styles from './Button.module.css'

export interface ButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger'
  size?: 'md' | 'sm'
  pressed?: boolean
}

export function Button(props: ButtonProps) {
  const rest = omit(props, 'variant', 'size', 'pressed', 'class', 'children')
  return (
    <button
      type="button"
      class={[styles.root, props.class]}
      data-variant={props.variant ?? 'default'}
      data-size={props.size ?? 'md'}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? 'true' : 'false'}
      {...rest}
    >
      {props.children}
    </button>
  )
}
