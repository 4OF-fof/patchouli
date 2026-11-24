import { For, Show, createSignal } from 'solid-js'
import type { Orphan } from '../../backend/types'
import { Button } from '../../ui/Button/Button'
import { Select } from '../../ui/Choice/Select'
import { Dialog } from '../../ui/Dialog/Dialog'
import styles from './dialogs.module.css'

const KIND: Record<Orphan['kind'], string> = { asset: '素材', project: 'プロジェクト', group: 'グループ' }

function Row(props: { orphan: Orphan; onRelink: (to: string) => void; onDiscard: () => void }) {
  const o = () => props.orphan
  const [to, setTo] = createSignal(o().candidates.length === 1 ? (o().candidates[0] ?? '') : '')
  return (
    <li class={styles.row}>
      <span class={styles.name}>
        <b>{o().name}</b>
        <small>{o().place ? `${KIND[o().kind]}・${o().place}` : KIND[o().kind]}</small>
      </span>
      <Show when={o().candidates.length} fallback={<span class={styles.none}>再リンクできる項目がありません</span>}>
        <Select
          class={styles.pick}
          label={`「${o().name}」の再リンク先`}
          value={to()}
          options={[{ value: '', label: '再リンク先を選択' }, ...o().candidates.map((c) => ({ value: c, label: c }))]}
          onChange={setTo}
        />
        <Button size="sm" disabled={!to()} onClick={() => props.onRelink(to())}>
          再リンク
        </Button>
      </Show>
      <Button size="sm" variant="quiet" onClick={() => props.onDiscard()}>
        削除
      </Button>
    </li>
  )
}

export interface OrphanDialogProps {
  orphans: Orphan[]
  onRelink: (meta: string, to: string) => void
  onDiscard: (meta: string) => void
  onClose: () => void
}

/** 本体が見つからない .meta を、名前を変えた先に再リンクするか、削除してもらう。 */
export function OrphanDialog(props: OrphanDialogProps) {
  return (
    <Dialog
      open
      class={styles.wide}
      title={`本体が見つからないメタ情報が ${props.orphans.length} 件あります`}
      description="名前を変更した素材やプロジェクトに再リンクするか、削除します。削除したメタ情報は、プロジェクトの概要とあわせてごみ箱に移動します。"
      onClose={props.onClose}
      actions={<Button onClick={() => props.onClose()}>保留</Button>}
    >
      <ul class={styles.rows}>
        <For each={props.orphans}>
          {(o) => (
            <Row orphan={o} onRelink={(to) => props.onRelink(o.meta, to)} onDiscard={() => props.onDiscard(o.meta)} />
          )}
        </For>
      </ul>
    </Dialog>
  )
}
