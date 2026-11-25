import { For, Show, createEffect, createSignal, onSettled } from 'solid-js'
import { Portal } from '@solidjs/web'
import { Icon, type IconName } from '../Icon/Icon'
import { LeavingProvider, useLeaving } from '../Presence/Presence'
import { delayOf } from '../tokens'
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

// 通知の層は新しい通知を上に重ねるために出し直すので、CSS の動きでは出ている通知まで動き直す。Web Animations で 1 度だけ動かす
const enter = (el: HTMLElement) => {
  const doc = el.ownerDocument
  if (doc.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const css = getComputedStyle(doc.documentElement)
  const rise = Number.parseFloat(css.getPropertyValue('--rise')) || 0
  el.animate(
    [
      { opacity: 0, translate: `0 ${rise * -1.5}px` },
      { opacity: 1, translate: '0 0' },
    ],
    { duration: Number.parseFloat(css.getPropertyValue('--dur')) || 0, easing: css.getPropertyValue('--ease') },
  )
}

/** 通知 1 つ。外のページより前に出す。 */
export function Toast(props: ToastProps) {
  const host = useHost()
  const leaving = useLeaving()
  const level = () => props.toast.level ?? 'info'
  let el!: HTMLDivElement
  onSettled(() => enter(el))
  return (
    <div
      ref={(e) => {
        el = e
        if (host().main) coverPage(e)
      }}
      class={[styles.toast, styles[level()]]}
      data-leaving={leaving() || undefined}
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

  // 外れた通知も、閉じる動きのあいだは並べておく
  let kept: ToastItem[] = []
  let out: ReadonlySet<number> = new Set()
  const [list, setList] = createSignal(kept)
  const [gone, setGone] = createSignal(out)
  const settle = (next: ToastItem[], nextOut: ReadonlySet<number>) => {
    kept = next
    out = nextOut
    setList(next)
    setGone(nextOut)
    if (!next.length && el.matches(':popover-open')) {
      held = false
      el.hidePopover()
    }
  }

  createEffect(
    () => ({ toasts: props.toasts, anchor: props.anchor }),
    ({ toasts, anchor }) => {
      const ids = toasts.map((t) => t.id)
      const fresh = ids.filter((id) => !timers.has(id))
      for (const [id, t] of timers)
        if (!ids.includes(id)) {
          clearTimeout(t)
          timers.delete(id)
        }
      for (const id of fresh) arm(id)
      const left = kept.filter((t) => !ids.includes(t.id) && !out.has(t.id))
      const next = [...kept, ...toasts.filter((t) => !kept.some((k) => k.id === t.id))]
      settle(next, left.length ? new Set([...out, ...left.map((t) => t.id)]) : out)
      if (left.length)
        setTimeout(
          () =>
            settle(
              kept.filter((t) => !left.includes(t)),
              new Set([...out].filter((id) => !left.some((t) => t.id === id))),
            ),
          delayOf(el, '--dur-out'),
        )
      if (!next.length) return
      // あとから開いたダイアログやメニューの下にならないよう、増えたら出し直して上に重ねる
      if (fresh.length) {
        if (el.matches(':popover-open')) el.hidePopover()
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
        <For each={list()}>
          {(t) => (
            <LeavingProvider value={() => gone().has(t.id)}>
              <Toast toast={t} onDismiss={(acted) => props.onDismiss(t.id, acted)} />
            </LeavingProvider>
          )}
        </For>
      </div>
    </Portal>
  )
}
