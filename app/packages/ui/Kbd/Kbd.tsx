import { For } from 'solid-js'
import styles from './Kbd.module.css'

/** keys は「Ctrl Shift P」のように半角スペースで区切る。 */
export function Kbd(props: { keys: string; class?: string }) {
  return (
    <span class={[styles.root, props.class]}>
      <For each={props.keys.split(' ')}>{(key) => <kbd class={styles.key}>{key}</kbd>}</For>
    </span>
  )
}
