import { For } from 'solid-js'
import type { RemoteAsk, RemotePermission } from '../../backend/types'
import { REMOTE_PERMISSIONS } from '../../model/remote'
import { Button } from '../../ui/Button/Button'
import { Dialog } from '../../ui/Dialog/Dialog'
import styles from './dialogs.module.css'

export interface RemoteAskDialogProps {
  ask: RemoteAsk
  /** permissions が undefined なら拒否 */
  onAnswer: (permissions: RemotePermission[] | undefined) => void
}

/** 初めて接続してきた CLI・拡張機能・アプリに、求められた権限を示して許可するかを尋ねる。 */
export function RemoteAskDialog(props: RemoteAskDialogProps) {
  const asked = () => REMOTE_PERMISSIONS.filter((p) => props.ask.permissions.includes(p.id))
  return (
    <Dialog
      open
      alert
      title={`「${props.ask.name}」からの接続を許可しますか？`}
      description="ライブラリを操作するための接続を求めています。許可すると次の権限を付与します。"
      onClose={() => props.onAnswer(undefined)}
      actions={
        <>
          <Button onClick={() => props.onAnswer(undefined)}>拒否</Button>
          <Button variant="primary" onClick={() => props.onAnswer(asked().map((p) => p.id))}>
            許可
          </Button>
        </>
      }
    >
      <ul class={styles.perms}>
        <For each={asked()}>{(p) => <li>{p.label}</li>}</For>
      </ul>
      <p class={styles.hint}>許可した内容は、設定の「コネクタ」で変更できます。</p>
    </Dialog>
  )
}
