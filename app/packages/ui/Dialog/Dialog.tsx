import { Show, createEffect, createUniqueId, onSettled } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'
import { useHost } from '../host'
import { Button } from '../Button/Button'
import { InLayer } from '../Popover/Popover'
import { layer, useLeave } from '@patchouli/motion'
import styles from './Dialog.module.css'

export interface DialogProps {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  /** 右下に並べるボタン。主要な操作を右端に置く */
  actions?: JSX.Element
  /** 確認を求めるダイアログのとき */
  alert?: boolean
  class?: string
  children?: JSX.Element
}

export function Dialog(props: DialogProps) {
  const host = useHost()
  const id = createUniqueId()
  const leaving = useLeave(() => el)
  const open = () => props.open && !leaving()
  let el!: HTMLDialogElement

  createEffect(open, (on) => {
    if (on && !el.open) el.showModal()
    else if (!on && el.open) el.close()
  })
  onSettled(() => () => el.open && el.close())

  return (
    <Portal mount={host().doc.body}>
      <dialog
        ref={el}
        class={[styles.root, layer.root, layer.scrim]}
        role={props.alert ? 'alertdialog' : undefined}
        aria-labelledby={`${id}-title`}
        aria-describedby={props.description ? `${id}-description` : undefined}
        onCancel={(e) => {
          e.preventDefault()
          props.onClose()
        }}
        onClose={() => open() && props.onClose()}
      >
        <div class={[styles.panel, layer.rise, props.class]}>
          <InLayer value={true}>
            <h2 id={`${id}-title`} class={styles.title}>
              {props.title}
            </h2>
            <Show when={props.description}>
              {(text) => (
                <p id={`${id}-description`} class={styles.description}>
                  {text()}
                </p>
              )}
            </Show>
            {props.children}
            <Show when={props.actions}>
              <div class={styles.actions}>{props.actions}</div>
            </Show>
          </InLayer>
        </div>
      </dialog>
    </Portal>
  )
}

export interface ConfirmDialogProps {
  open: boolean
  /** 閉じたとき。確定して閉じたときは onConfirm のあとに 'confirm' で呼ぶ */
  onClose: (reason: 'confirm' | 'cancel') => void
  onConfirm: () => void
  title: string
  description: string
  confirmLabel: string
  /** 元に戻せない削除など */
  danger?: boolean
  children?: JSX.Element
}

export function ConfirmDialog(props: ConfirmDialogProps) {
  return (
    <Dialog
      open={props.open}
      onClose={() => props.onClose('cancel')}
      title={props.title}
      description={props.description}
      alert
      actions={
        <>
          <Button autofocus onClick={() => props.onClose('cancel')}>
            キャンセル
          </Button>
          <Button
            variant={props.danger ? 'danger' : 'primary'}
            onClick={() => {
              props.onConfirm()
              props.onClose('confirm')
            }}
          >
            {props.confirmLabel}
          </Button>
        </>
      }
    >
      {props.children}
    </Dialog>
  )
}
