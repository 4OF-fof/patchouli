import { Show, createSignal, onSettled } from 'solid-js'
import { msOf } from '@patchouli/motion'
import { Spinner } from '@patchouli/ui'
import { WindowButtons } from '@patchouli/frame'
import styles from './LibraryLoading.module.css'

/** ライブラリを開いているあいだアプリの代わりに出す画面。すぐ開けたときのちらつきを防ぐため、スピナーは少し待ってから出す。 */
export function LibraryLoading() {
  let root!: HTMLDivElement
  const [slow, setSlow] = createSignal(false)
  onSettled(() => {
    const t = window.setTimeout(() => setSlow(true), msOf(root, '--delay-busy'))
    return () => clearTimeout(t)
  })
  return (
    <div ref={root} class={styles.root}>
      <header class={styles.top} data-tauri-drag-region>
        <span class={styles.drag} data-tauri-drag-region />
        <WindowButtons />
      </header>
      <section class={styles.body} aria-label="ライブラリを読み込んでいます" aria-busy="true">
        <Show when={slow()}>
          <Spinner size={28} />
        </Show>
      </section>
    </div>
  )
}
