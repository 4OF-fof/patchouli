import { Show, createSignal } from 'solid-js'
import { Button, ConfirmDialog, Dialog, Input, Segmented } from '@patchouli/ui'
import styles from './dialogs.module.css'

export interface TagMergeDialogProps {
  from: string
  to: string
  /** 名前を変えるタグが付いた項目の数 */
  count: number
  /** 両方のタグに概要があり、どちらを残すか選んでもらうとき */
  covers?: boolean
  /** 秘匿ライブラリを開いているとき。残さない概要はごみ箱に移さず、直接消す */
  sealed?: boolean
  onMerge: (keepFrom: boolean) => void
  onRename: (to: string) => void
  onClose: () => void
}

/** タグの名前を、すでにあるタグの名前に変えようとしたとき。 */
export function TagMergeDialog(props: TagMergeDialogProps) {
  const [keep, setKeep] = createSignal<'to' | 'from'>('to')
  const [other, setOther] = createSignal(props.to)
  const renamable = () => !!other().trim() && other().trim() !== props.to
  const rename = () => renamable() && props.onRename(other().trim())
  return (
    <Dialog
      open
      title={`「# ${props.to}」はすでに存在します`}
      description={`「# ${props.from}」が付いた ${props.count} 件を「# ${props.to}」に統合するか、別の名前に変更します`}
      onClose={props.onClose}
      actions={
        <>
          <Button onClick={() => props.onClose()}>キャンセル</Button>
          <Button variant="primary" onClick={() => props.onMerge(keep() === 'from')}>
            統合
          </Button>
        </>
      }
    >
      <Show when={props.covers}>
        <div class={styles.field}>
          <span class={styles.label}>統合後に残す概要</span>
          <Segmented
            label="統合後に残す概要"
            value={keep()}
            onChange={setKeep}
            options={[
              { value: 'to', label: `「# ${props.to}」の概要` },
              { value: 'from', label: `「# ${props.from}」の概要` },
            ]}
          />
          <span class={styles.hint}>
            {props.sealed ? '残さない概要は完全に削除します' : '残さない概要はごみ箱に移動します'}
          </span>
        </div>
      </Show>
      <div class={styles.rename}>
        <Input
          class={styles.grow}
          aria-label="別のタグ名"
          value={other()}
          onInput={setOther}
          onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && rename()}
        />
        <Button disabled={!renamable()} onClick={rename}>
          名前を変更
        </Button>
      </div>
    </Dialog>
  )
}

export interface TagGoneDialogProps {
  tag: string
  /** 秘匿ライブラリを開いているとき。概要はごみ箱に移さず、直接消す */
  sealed?: boolean
  onDelete: () => void
  onClose: () => void
}

/** 概要のあるタグが、どの項目にも付かなくなったとき。 */
export function TagGoneDialog(props: TagGoneDialogProps) {
  return (
    <ConfirmDialog
      open
      title={`「# ${props.tag}」が付いた項目がなくなりました`}
      description={`このタグの概要を削除しますか？ ${props.sealed ? 'この操作は元に戻せません。' : '概要はごみ箱に移動します。'}`}
      confirmLabel="削除"
      danger
      onConfirm={props.onDelete}
      onClose={props.onClose}
    />
  )
}
