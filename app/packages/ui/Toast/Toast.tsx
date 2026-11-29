import { For, Show, children, createEffect, createSignal, onSettled, untrack } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'
import { LeavingProvider, createPresence, enter, useLeaving } from '@patchouli/motion'
import { Icon, type IconName } from '../Icon/Icon'
import { coverLayer, useHost } from '../host'
import type { ToastInit, ToastItem, ToastLevel } from './toaster'
import styles from './Toast.module.css'

const LIFETIME = 4000
/** 通知を出している別のウィンドウが閉じたかを見る間隔（ms）。 */
const CLOSED_POLL = 250

/** 閉じるボタンを押すまで残す通知。 */
const lasting = (t: ToastInit) => t.level === 'warning' || t.level === 'error'

// 別のウィンドウの要素は instanceof にならないので、持っているもので見分ける
const isNode = (t: EventTarget | null): t is Node => !!t && 'nodeType' in t
const isHtml = (a: Element): a is HTMLElement => 'offsetParent' in a

/** 本体は出すときに下からせり上げるので、動いている途中で測ってもずれないよう、本体自身の transform を除いて測る */
const boxOf = (a: Element) => {
  if (!isHtml(a) || !a.offsetParent) return a.getBoundingClientRect()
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

/** 通知 1 つ。外のページより前に出す。 */
export function Toast(props: ToastProps) {
  const host = useHost()
  const leaving = useLeaving()
  const level = () => props.toast.level ?? 'info'
  let el!: HTMLDivElement
  // 通知の層は新しい通知を上に重ねるために出し直すので、CSS の動きでは出ている通知まで動き直す
  onSettled(() => enter(el, 'drop'))
  return (
    <div
      ref={(e) => {
        el = e
        if (host().main) coverLayer(e)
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
  let sized: ResizeObserver | undefined
  const [doc, setDoc] = createSignal<Document>()
  const place = () => {
    if (anchor && !anchor.isConnected) return relocate()
    const r = anchor && boxOf(anchor)
    const win = el.ownerDocument.defaultView ?? window
    el.toggleAttribute('data-anchored', !!r)
    el.style.top = `${r ? r.top : 0}px`
    el.style.left = `${r ? r.left + r.width / 2 : win.innerWidth / 2}px`
    el.style.setProperty('--room', `${r ? r.width : win.innerWidth}px`)
  }
  const follow = (a: Element | undefined) => {
    if (a === anchor) return
    sized?.disconnect()
    sized = undefined
    anchor = a
    if (!a) return
    const win = a.ownerDocument.defaultView ?? window
    sized = new win.ResizeObserver(() => {
      if (el.matches(':popover-open')) place()
    })
    sized.observe(a)
  }
  // あとから開いたダイアログやメニューの下にならないよう、出し直して上に重ねる
  const raise = () => {
    if (el.matches(':popover-open')) el.hidePopover()
    el.showPopover()
    place()
  }
  /** 本体を読み直す。lift のときは上に重ね直す。ほかの窓に移るときは、移ってから出す */
  function relocate(lift = false) {
    const a = untrack(() => props.anchor)
    follow(a?.isConnected && !a.ownerDocument.defaultView?.closed ? a : undefined)
    const to = anchor?.ownerDocument ?? host().doc
    if (to !== el.ownerDocument) setDoc(to)
    else if (lift && any()) raise()
    else if (el.matches(':popover-open')) place()
  }
  // 操作中の所が変わっても動かさないが、置いていた本体が隠れたら読み直す。隠れるのは少し遅れることがあるので、次の描画の前に見る
  createEffect(
    () => props.anchor,
    () => {
      const win = el.ownerDocument.defaultView ?? window
      const id = win.requestAnimationFrame(() => {
        if (anchor && any() && !anchor.checkVisibility({ visibilityProperty: true })) relocate()
      })
      return () => win.cancelAnimationFrame(id)
    },
  )
  createEffect(
    () => doc() ?? host().doc,
    (d) => {
      if (el.ownerDocument === d && any()) raise()
      const win = d.defaultView
      if (!win) return undefined
      const resize = () => {
        if (el.matches(':popover-open')) place()
      }
      win.addEventListener('resize', resize)
      // 別のウィンドウは閉じても知らせが来ないので、閉じたかを見て、閉じたら置き場所を読み直す
      const poll = d === host().doc ? undefined : setInterval(() => win.closed && relocate(), CLOSED_POLL)
      return () => {
        win.removeEventListener('resize', resize)
        clearInterval(poll)
      }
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
    sized?.disconnect()
  })

  return (
    <Portal mount={(doc() ?? host().doc).body}>
      <div
        ref={el}
        popover="manual"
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
            <LeavingProvider value={() => list.leaving(t)}>
              <Toast toast={t} onDismiss={(acted) => props.onDismiss(t.id, acted)} />
            </LeavingProvider>
          )}
        </For>
      </div>
    </Portal>
  )
}
