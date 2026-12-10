import { Show, createEffect, createSignal, createUniqueId, onSettled, untrack } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'
import { spendEnter } from '../enter'
import { useHost } from '../host'
import { openerOf } from '../press'
import { Button } from '../Button/Button'
import { Input } from '../Input/Input'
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

  const close = () => {
    if (!el.open) return
    spendEnter()
    el.close()
  }
  createEffect(open, (on) => {
    if (!on) close()
    else if (!el.open) {
      openerOf(el.ownerDocument)
      el.showModal()
    }
  })
  onSettled(() => close)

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

export interface NameDialogProps {
  open: boolean
  onClose: () => void
  /** 決めたとき。前後の空白を除いた名前を渡し、そのあとで onClose を呼ぶ */
  onConfirm: (name: string) => void
  /** 開いたときの名前。名前の変更では今の名前 */
  name: string
  /** 作るときの見出し（「フォルダを作成」など）。あれば最初の名前のままでも決められる。省くと名前の変更になる */
  create?: string
  placeholder?: string
  /** 前後の空白を除いた名前を確かめる。文を返すと欄に出し、決められなくする */
  check?: (name: string) => string | undefined
}

/** 名前を入れて作る・変えるダイアログ。空の名前と、変更では今と同じ名前には決められない */
export function NameDialog(props: NameDialogProps) {
  const [name, setName] = createSignal(props.name)
  createEffect(
    () => props.open && untrack(() => props.name),
    (start) => {
      if (start !== false) setName(start)
    },
  )
  const trimmed = () => name().trim()
  const error = () => (trimmed() ? props.check?.(trimmed()) : undefined)
  const ready = () => !!trimmed() && !error() && (!!props.create || trimmed() !== props.name)
  const confirm = () => {
    if (!ready()) return
    props.onConfirm(trimmed())
    props.onClose()
  }
  return (
    <Dialog
      open={props.open}
      title={props.create ?? '名前を変更'}
      onClose={props.onClose}
      actions={
        <>
          <Button onClick={() => props.onClose()}>キャンセル</Button>
          <Button variant="primary" disabled={!ready()} onClick={confirm}>
            {props.create ? '作成' : '変更'}
          </Button>
        </>
      }
    >
      <Input
        aria-label="新しい名前"
        placeholder={props.placeholder}
        value={name()}
        error={error()}
        autofocus
        onInput={setName}
        onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && confirm()}
      />
    </Dialog>
  )
}
