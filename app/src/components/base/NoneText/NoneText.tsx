import type { JSX } from '@solidjs/web'
import styles from './NoneText.module.css'

export function NoneText(props: { children: JSX.Element }) {
  return <span class={styles.root}>{props.children}</span>
}
