import { Show, createSignal } from 'solid-js'
import type { LibraryActions } from '../../backend/types'
import { Button } from '../../ui/Button/Button'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { LibrariesDialog } from '../dialogs/LibrariesDialog'
import { WindowButtons } from './WindowButtons'
import styles from './LibraryError.module.css'

export interface LibraryErrorProps {
  /** 開けなかった理由 */
  reason: string
  libraries?: LibraryActions
  /** フォルダを選択して開く。選択したら true */
  onChoose?: () => Promise<boolean>
  /** 切り替えたあとに読み込み直す */
  onReopen: () => void
}

/** ライブラリを開けなかったときに、アプリの代わりに出す画面。 */
export function LibraryError(props: LibraryErrorProps) {
  const [picking, setPicking] = createSignal(false)
  const choose = async () => {
    if (await props.onChoose?.()) props.onReopen()
  }
  return (
    <div class={styles.root}>
      <header class={styles.top} data-tauri-drag-region>
        <span class={styles.drag} data-tauri-drag-region />
        <WindowButtons />
      </header>
      <section class={styles.body} aria-label="ライブラリを開けませんでした">
        <EmptyState
          icon="library"
          text="ライブラリを開けませんでした"
          action={
            <>
              <p class={styles.reason}>{props.reason}</p>
              <Show when={props.libraries || props.onChoose}>
                <Button onClick={() => (props.libraries ? setPicking(true) : void choose())}>
                  ライブラリを切り替え
                </Button>
              </Show>
            </>
          }
        />
      </section>
      <Show when={picking() && props.libraries}>
        {(l) => (
          <LibrariesDialog
            libraries={l()}
            onChoose={props.onChoose && choose}
            onReopen={props.onReopen}
            onClose={() => setPicking(false)}
          />
        )}
      </Show>
    </div>
  )
}
