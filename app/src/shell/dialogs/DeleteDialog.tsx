import { For, Show } from 'solid-js'
import { ConfirmDialog } from '../../ui/Dialog/Dialog'
import styles from './dialogs.module.css'

/** 名前を並べる数。残りは件数だけ出す */
const LISTED = 5

export interface DeleteDialogProps {
  items: { name: string; note?: boolean }[]
  onDelete: () => void
  onClose: () => void
}

export function DeleteDialog(props: DeleteDialogProps) {
  const n = () => props.items.length
  const notes = () => props.items.filter((i) => i.note).length
  const what = () =>
    notes() === n()
      ? 'ノートをごみ箱に移動します。'
      : notes()
        ? 'ノートと素材のファイルをごみ箱に移動します。'
        : 'ファイルをごみ箱に移動します。'
  return (
    <ConfirmDialog
      open
      title={n() === 1 ? `「${props.items[0]?.name}」を削除しますか？` : `${n()} 件を削除しますか？`}
      description={what()}
      confirmLabel="削除"
      danger
      onConfirm={props.onDelete}
      onClose={props.onClose}
    >
      <Show when={n() > 1}>
        <ul class={styles.names}>
          <For each={props.items.slice(0, LISTED)}>{(i) => <li>{i.name}</li>}</For>
          <Show when={n() > LISTED}>
            <li class={styles.more}>ほか {n() - LISTED} 件</li>
          </Show>
        </ul>
      </Show>
    </ConfirmDialog>
  )
}
