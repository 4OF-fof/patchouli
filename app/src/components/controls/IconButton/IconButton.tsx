import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import styles from './IconButton.module.css'

export interface IconButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  look?: 'plain' | 'float'
}

export function IconButton(props: IconButtonProps) {
  const rest = omit(props, 'label', 'look', 'class', 'children')
  return (
    <button
      type="button"
      class={[styles.root, props.class]}
      data-look={props.look ?? 'plain'}
      aria-label={props.label}
      data-tip={props.label}
      {...rest}
    >
      {props.children}
    </button>
  )
}
