import { For, Show, createSignal, onSettled } from 'solid-js'
import type { KnownLibrary, LibraryActions } from '../../backend/types'
import { createBusy } from '../../model/busy'
import { touchedLabel } from '../../model/library'
import { Button } from '../../ui/Button/Button'
import { IconButton } from '../../ui/Button/IconButton'
import { Dialog } from '../../ui/Dialog/Dialog'
import styles from './LibrariesDialog.module.css'

export interface LibrariesDialogProps {
  libraries: LibraryActions
  /** フォルダを選んで開くとき。選ぶ画面がない環境では省く */
  onChoose?: () => Promise<void>
  /** 切り替えたあとに読み込み直す */
  onReopen: () => void
  onClose: () => void
}

/** 開いたことのあるライブラリを並べ、切り替えるか、別のフォルダを選んでもらう。 */
export function LibrariesDialog(props: LibrariesDialogProps) {
  const { busy, error, run } = createBusy()
  const [known, setKnown] = createSignal<KnownLibrary[]>()
  const load = () => run('', async () => setKnown(await props.libraries.list()))
  onSettled(() => {
    void load()
  })
  const today = new Date()
  const open = (l: KnownLibrary) =>
    void run(`「${l.name}」を開いています`, async () => {
      await props.libraries.switch(l.path)
      props.onReopen()
    })
  const forget = (l: KnownLibrary) =>
    void run('', async () => {
      await props.libraries.forget(l.path)
      setKnown(await props.libraries.list())
    })
  const state = (l: KnownLibrary) =>
    l.current ? '使用中' : l.exists ? touchedLabel(today, new Date(l.opened)) : '未検出'

  return (
    <Dialog
      open
      class={styles.root}
      title="ライブラリ"
      onClose={props.onClose}
      actions={
        <>
          <Button onClick={() => props.onClose()}>閉じる</Button>
          <Show when={props.onChoose}>
            {(choose) => (
              <Button
                variant="primary"
                disabled={busy() !== undefined}
                onClick={() => void run('フォルダを選択しています', choose())}
              >
                フォルダを選択…
              </Button>
            )}
          </Show>
        </>
      }
    >
      <Show when={error() || busy()}>
        <p class={styles.status} data-error={!!error() || undefined} role="status">
          {error() ?? `${busy()}…`}
        </p>
      </Show>
      <Show when={known()} fallback={<p class={styles.none}>読み込み中…</p>}>
        {(ls) => (
          <Show when={ls().length} fallback={<p class={styles.none}>履歴はまだありません</p>}>
            <ul class={styles.list}>
              <For each={ls()}>
                {(l) => (
                  <li class={styles.row} data-missing={!l.exists || undefined} data-current={l.current || undefined}>
                    <button
                      type="button"
                      class={styles.open}
                      disabled={!l.exists || l.current || busy() !== undefined}
                      data-tip={l.path}
                      onClick={() => open(l)}
                    >
                      <b>{l.name}</b>
                      <span class={styles.path}>{l.path}</span>
                    </button>
                    <span class={styles.when}>{state(l)}</span>
                    <Show when={!l.current}>
                      <IconButton
                        size="sm"
                        icon="close"
                        label={`「${l.name}」を履歴から削除`}
                        disabled={busy() !== undefined}
                        onClick={() => forget(l)}
                      />
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        )}
      </Show>
    </Dialog>
  )
}
