import { For, Show, createEffect, onSettled } from 'solid-js'
import { Portal } from '@solidjs/web'
import { Icon, type IconName } from '../Icon/Icon'
import { coverPage } from '../../media/WebPage/layer'
import { useHost } from '../../window/host'
import type { ToastInit, ToastItem, ToastLevel } from './toaster'
import styles from './Toast.module.css'

const LIFETIME = 4000

const LEVEL_ICON: Record<ToastLevel, IconName> = {
  info: 'info',
  success: 'success',
  warning: 'warning',
  error: 'error',
}

export interface ToastProps {
  toast: ToastInit
  /** acted は action を押して消したとき */
  onDismiss: (acted?: boolean) => void
}

/** 通知 1 つ。外のページより前に出す。 */
export function Toast(props: ToastProps) {
  const host = useHost()
  const level = () => props.toast.level ?? 'info'
  return (
    <div
      ref={(e) => {
        if (host().main) coverPage(e)
      }}
      class={[styles.toast, styles[level()]]}
      role={level() === 'error' ? 'alert' : 'status'}
    >
      <Icon name={props.toast.icon ?? LEVEL_ICON[level()]} class={styles.icon} />
      <span class={styles.message}>{props.toast.message}</span>
      <Show when={props.toast.action}>
        {(action) => (
          <button
            type="button"
            class={styles.action}
            onClick={() => {
              props.onDismiss(true)
              action().run()
            }}
          >
            {action().label}
          </button>
        )}
      </Show>
      <button type="button" class={styles.close} aria-label="閉じる" onClick={() => props.onDismiss()}>
        <Icon name="close" size={14} />
      </button>
    </div>
  )
}

export interface ToastAreaProps {
  toasts: ToastItem[]
  onDismiss: (id: number, acted?: boolean) => void
  /** 帯の下の本体。上端の中央に出す。省くと窓の上端の中央 */
  anchor?: Element
}

/** 通知を並べる層。カーソルを合わせている間とフォーカスがある間は閉じるのを待つ。 */
export function ToastArea(props: ToastAreaProps) {
  const host = useHost()
  let el!: HTMLDivElement
  let held = false
  const timers = new Map<number, ReturnType<typeof setTimeout>>()

  const arm = (id: number) => {
    clearTimeout(timers.get(id))
    timers.set(
      id,
      setTimeout(() => {
        if (held) return
        timers.delete(id)
        props.onDismiss(id)
      }, LIFETIME),
    )
  }
  const hold = () => {
    held = true
  }
  const release = () => {
    if (el.matches(':hover') || el.contains(el.ownerDocument.activeElement)) return
    held = false
    for (const id of timers.keys()) arm(id)
  }

  const place = (anchor: Element | undefined) => {
    const r = anchor?.getBoundingClientRect()
    const win = el.ownerDocument.defaultView ?? window
    el.style.top = `${r ? r.top : 0}px`
    el.style.left = `${r ? r.left + r.width / 2 : win.innerWidth / 2}px`
  }

  createEffect(
    () => ({ ids: props.toasts.map((t) => t.id), anchor: props.anchor }),
    ({ ids, anchor }) => {
      const fresh = ids.filter((id) => !timers.has(id))
      for (const [id, t] of timers)
        if (!ids.includes(id)) {
          clearTimeout(t)
          timers.delete(id)
        }
      for (const id of fresh) arm(id)
      const shown = el.matches(':popover-open')
      if (!ids.length) {
        held = false
        if (shown) el.hidePopover()
        return
      }
      // あとから開いたダイアログやメニューの下にならないよう、増えたら出し直して上に重ねる
      if (fresh.length) {
        if (shown) el.hidePopover()
        el.showPopover()
      }
      place(anchor)
    },
  )

  onSettled(() => () => {
    for (const t of timers.values()) clearTimeout(t)
  })

  return (
    <Portal mount={host().doc.body}>
      <div
        ref={el}
        popover="manual"
        class={styles.area}
        onPointerEnter={hold}
        onPointerLeave={release}
        onFocusIn={hold}
        onFocusOut={(e) => {
          if (!(e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) queueMicrotask(release)
        }}
      >
        <For each={props.toasts}>{(t) => <Toast toast={t} onDismiss={(acted) => props.onDismiss(t.id, acted)} />}</For>
      </div>
    </Portal>
  )
}
