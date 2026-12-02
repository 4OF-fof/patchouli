import { Show } from 'solid-js'
import { Spinner, useDelayed } from '@patchouli/ui'
import { WindowButtons } from '@patchouli/frame'
import styles from './LibraryLoading.module.css'

/** ライブラリを開いているあいだアプリの代わりに出す画面。すぐ開けたときのちらつきを防ぐため、スピナーは少し待ってから出す。 */
export function LibraryLoading() {
  const slow = useDelayed(() => true, '--delay-busy')
  return (
    <div class={styles.root}>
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
