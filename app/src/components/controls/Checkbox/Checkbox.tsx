import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon } from '../../../ui/Icon/Icon'
import styles from './Checkbox.module.css'

export type CheckboxProps = Omit<JSX.InputHTMLAttributes<HTMLInputElement>, 'type'>

export function Checkbox(props: CheckboxProps) {
  const rest = omit(props, 'class')
  return (
    <span class={[styles.root, props.class]}>
      <input type="checkbox" class={styles.box} {...rest} />
      <Icon name="check" size={12} class={styles.mark} />
    </span>
  )
}
