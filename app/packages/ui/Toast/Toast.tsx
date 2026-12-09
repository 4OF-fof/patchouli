import { For, Show, children, createEffect, createSignal, onSettled, untrack } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'
import { LeavingProvider, createPresence, enter, leave, onChange, useLeave } from '@patchouli/motion'
import { Icon, type IconName } from '../Icon/Icon'
import { isHTMLElement, isNode, requestFrame, winOf } from '../dom'
import { hostOf, openHosts, useHost } from '../host'
import { onTop } from '../onTop'
import { useResize } from '../size'
import type { ToastInit, ToastItem, ToastLevel } from './toaster'
import styles from './Toast.module.css'

const LIFETIME = 4000

/** 閉じるボタンを押すまで残す通知。 */
const lasting = (t: ToastInit) => t.level === 'warning' || t.level === 'error'

/** 本体は出すときに下からせり上げるので、動いている途中で測ってもずれないよう、本体自身の transform を除いて測る */
const boxOf = (a: Element) => {
  if (!isHTMLElement(a) || !a.offsetParent) return a.getBoundingClientRect()
  const p = a.offsetParent
  const r = p.getBoundingClientRect()
  return { top: r.top + p.clientTop + a.offsetTop, left: r.left + p.clientLeft + a.offsetLeft, width: a.offsetWidth }
}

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

/** 通知 1 つ。本文が長いときは切り詰め、「全文を表示」で通知の中に広げる。 */
export function Toast(props: ToastProps) {
  const leaving = useLeave(() => el)
  const level = () => props.toast.level ?? 'info'
  const [long, setLong] = createSignal(false)
  const [open, setOpen] = createSignal(false)
  let el!: HTMLDivElement
  let text!: HTMLSpanElement
  // 広げているあいだの scrollHeight は切り詰めでなくスクロールの分を表すので、たたんだときに測る
  const sized = useResize(() => {
    if (!open()) setLong(text.scrollHeight > text.clientHeight + 1)
  })
  // 通知の層はほかの要素の上に重ねるために出し直すので、CSS の動きでは出ている通知まで動き直す
  onSettled(() => {
    enter(el, 'drop')
    sized.observe(text)
  })
  onChange(leaving, (on) => (on ? leave(el, 'drop') : enter(el, 'drop')))
  return (
    <div
      ref={el}
      class={[styles.toast, styles[level()]]}
      data-leaving={leaving() || undefined}
      data-long={long() || undefined}
      role={level() === 'error' ? 'alert' : 'status'}
    >
      <Icon name={props.toast.icon ?? LEVEL_ICON[level()]} class={styles.icon} />
      <span ref={text} class={styles.message} data-open={open() || undefined}>
        {props.toast.message}
      </span>
      <Show when={long()}>
        <button
          type="button"
          class={styles.more}
          aria-expanded={open() ? 'true' : 'false'}
          onClick={() => setOpen((v) => !v)}
        >
          {open() ? '折りたたむ' : '全文を表示'}
        </button>
      </Show>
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
  /**
   * 帯の下の本体。その上端の中央に、その幅に収めて出す。別のウィンドウの要素なら、その窓に出す。
   * 通知が増えたときと、前の本体がなくなったか隠れたときに読み直す。省くと窓の上端の中央に、帯の高さだけ下げて出す
   */
  anchor?: Element
  /** 閉じるボタンを押すまで残す知らせ。列の先頭に並べる */
  children?: JSX.Element
}

/** 通知を並べる層。warning と error 以外は時間で閉じ、カーソルを合わせている間とフォーカスがある間は閉じるのを待つ。 */
export function ToastArea(props: ToastAreaProps) {
  const host = useHost()
  let el!: HTMLDivElement
  let held = false
  const shown = new Set<number>()
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  const notices = children(() => props.children)
  const noticeCount = () => notices.toArray().filter(Boolean).length
  let notified = 0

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

  // 外れた通知も、閉じる動きのあいだは並べておく
  const list = createPresence(
    () => props.toasts,
    (t) => t.id,
  )
  const any = () => props.toasts.length > 0 || list.items().length > 0 || noticeCount() > 0

  // 読み直すまで同じ本体に置き、大きさが変わったら置き直す
  let anchor: Element | undefined
  const [doc, setDoc] = createSignal<Document>()
  const place = () => {
    if (anchor && !anchor.isConnected) return relocate()
    const r = anchor && boxOf(anchor)
    const win = winOf(el)
    el.toggleAttribute('data-anchored', !!r)
    el.style.top = `${r ? r.top : 0}px`
    el.style.left = `${r ? r.left + r.width / 2 : win.innerWidth / 2}px`
    el.style.setProperty('--room', `${r ? r.width : win.innerWidth}px`)
  }
  const sized = useResize(
    () => {
      if (el.matches(':popover-open')) place()
    },
    { sameFrame: true },
  )
  const follow = (a: Element | undefined) => {
    if (a === anchor) return
    if (anchor) sized.unobserve(anchor)
    anchor = a
    if (a) sized.observe(a)
  }
  const show = () => {
    if (!el.matches(':popover-open')) el.showPopover()
    place()
  }
  /** 本体を読み直す。open のときは閉じていれば出す。ほかの窓に移るときは、移ってから出す */
  function relocate(open = false) {
    const a = untrack(() => props.anchor)
    follow(a?.isConnected && hostOf(winOf(a)) ? a : undefined)
    const to = anchor?.ownerDocument ?? host().doc
    if (to !== el.ownerDocument) setDoc(to)
    else if (open && any()) show()
    else if (el.matches(':popover-open')) place()
  }
  // 操作中の所が変わっても動かさないが、置いていた本体が隠れたら読み直す。隠れるのは少し遅れることがあるので、次の描画の前に見る
  createEffect(
    () => props.anchor,
    () =>
      requestFrame(el, () => {
        if (anchor && any() && !anchor.checkVisibility({ visibilityProperty: true })) relocate()
      }),
  )
  // 置いていた窓が閉じたら、置き場所を読み直す
  createEffect(
    () => {
      const d = doc() ?? host().doc
      return openHosts().some((h) => h.doc === d) ? d : undefined
    },
    (d) => {
      if (!d) {
        relocate()
        return undefined
      }
      if (el.ownerDocument === d && any()) show()
      const win = winOf(d)
      const resize = () => {
        if (el.matches(':popover-open')) place()
      }
      win.addEventListener('resize', resize)
      return () => win.removeEventListener('resize', resize)
    },
  )

  createEffect(any, (on) => {
    if (on || !el.matches(':popover-open')) return
    held = false
    el.hidePopover()
  })

  createEffect(
    () => ({ toasts: props.toasts, count: noticeCount() }),
    ({ toasts, count }) => {
      const ids = toasts.map((t) => t.id)
      const fresh = toasts.filter((t) => !shown.has(t.id))
      for (const id of shown)
        if (!ids.includes(id)) {
          clearTimeout(timers.get(id))
          timers.delete(id)
          shown.delete(id)
        }
      for (const t of fresh) {
        shown.add(t.id)
        if (!lasting(t)) arm(t.id)
      }
      const more = count > notified
      notified = count
      if (fresh.length || more) relocate(true)
    },
  )

  onSettled(() => () => {
    for (const t of timers.values()) clearTimeout(t)
  })

  return (
    <Portal mount={(doc() ?? host().doc).body}>
      <div
        ref={el}
        popover="manual"
        data-on-top={onTop('toast')}
        data-cover="contents"
        class={styles.area}
        onPointerEnter={hold}
        onPointerLeave={release}
        onFocusIn={hold}
        onFocusOut={(e) => {
          if (!(isNode(e.relatedTarget) && el.contains(e.relatedTarget))) queueMicrotask(release)
        }}
      >
        {notices()}
        <For each={list.items()}>
          {(t) => (
            <LeavingProvider value={list.leave(t)}>
              <Toast toast={t} onDismiss={(acted) => props.onDismiss(t.id, acted)} />
            </LeavingProvider>
          )}
        </For>
      </div>
    </Portal>
  )
}
