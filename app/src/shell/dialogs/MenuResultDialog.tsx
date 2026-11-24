import { For, createSignal } from 'solid-js'
import { Button } from '../../ui/Button/Button'
import { IconButton } from '../../ui/Button/IconButton'
import { Dialog } from '../../ui/Dialog/Dialog'
import styles from './dialogs.module.css'

export interface MenuResultRow {
  label: string
  value: string
}

export interface MenuResultDialogProps {
  title: string
  rows: MenuResultRow[]
  onCopy: (value: string) => void
  onClose: () => void
}

/** プラグインの右クリックメニューの項目が返した行を並べる。 */
export function MenuResultDialog(props: MenuResultDialogProps) {
  const [copied, setCopied] = createSignal<number>()
  return (
    <Dialog
      open
      class={styles.result}
      title={props.title}
      onClose={props.onClose}
      actions={<Button onClick={() => props.onClose()}>閉じる</Button>}
    >
      <dl class={styles.values}>
        <For each={props.rows}>
          {(r, i) => (
            <div class={styles.value}>
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
              <IconButton
                size="sm"
                icon={copied() === i() ? 'check' : 'copy'}
                label={copied() === i() ? 'コピーしました' : `「${r.label}」をコピー`}
                onClick={() => {
                  props.onCopy(r.value)
                  setCopied(i())
                }}
              />
            </div>
          )}
        </For>
      </dl>
    </Dialog>
  )
}
