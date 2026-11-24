import { Show, children, createEffect, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { IconButton } from '../../ui/Button/IconButton'
import { Slide } from '../../ui/Slide/Slide'
import { delayOf } from '../../ui/tokens'
import type { WindowControls } from '../../window/controls'
import { useHost } from '../../window/host'
import { relayed } from '../../window/viewport'
import { WindowButtons } from './WindowButtons'
import styles from './Frame.module.css'

/** サイドバーの置き方に合わせて、Frame が中身に渡すもの。 */
export interface SidebarSlot {
  class: string
}

/** 操作しているタブの戻る・進む */
export interface FrameHistory {
  canBack: boolean
  canForward: boolean
  onBack: () => void
  onForward: () => void
}

export interface FrameProps {
  /** 上の列に並べるタブ */
  tabs: JSX.Element
  history?: FrameHistory
  sidebar: (slot: SidebarSlot) => JSX.Element
  /** 固定して左のペインに出しているか */
  sidebarOpen: boolean
  onSidebar: (open: boolean) => void
  window?: WindowControls
  toast?: JSX.Element
  children?: JSX.Element
}

/** pane は左上のボタンで固定したとき、hover は閉じているときに左端にカーソルを合わせたとき */
type Mode = 'pane' | 'hover'

/** 窓の骨組み。上の列にタブ、その下にサイドバーと page を置く。 */
export function Frame(props: FrameProps) {
  const host = useHost()
  const toast = children(() => props.toast)
  const [hover, setHover] = createSignal(false)
  const [closing, setClosing] = createSignal(false)
  const mode = (): Mode | undefined => (props.sidebarOpen ? 'pane' : hover() ? 'hover' : undefined)
  const floating = () => mode() === 'hover'
  let timer: ReturnType<typeof setTimeout> | undefined
  const later = (name: `--delay-${string}`, f: () => void) => {
    clearTimeout(timer)
    timer = setTimeout(f, delayOf(host().doc.documentElement, name))
  }
  onCleanup(() => clearTimeout(timer))
  const finish = () => {
    clearTimeout(timer)
    setClosing(false)
    setHover(false)
  }
  // 動きを減らす設定では animationend が来ないので、すぐに閉じる
  const close = () => {
    clearTimeout(timer)
    if (!hover() || closing()) return
    if (host().win.matchMedia('(prefers-reduced-motion: reduce)').matches) finish()
    else setClosing(true)
  }
  createEffect(
    () => props.sidebarOpen,
    (open) => {
      if (open) finish()
    },
  )
  // 重ねているあいだは、page より先に Esc を受けて閉じる。別のウィンドウから本体に送られてきたものは受けない
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || relayed.has(e)) return
    e.preventDefault()
    close()
  }
  // 開いた直後のカーソルは左端の隙間にあってサイドバーの外なので、離れたかは要素の出入りでなく位置で見る
  let float: HTMLDivElement | undefined
  let leaving = false
  const move = (e: PointerEvent) => {
    if (closing()) return
    const r = float?.getBoundingClientRect()
    if (r && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
      leaving = false
      clearTimeout(timer)
    } else if (!leaving) {
      leaving = true
      later('--delay-hover-close', close)
    }
  }
  createEffect(
    () => floating() && host().win,
    (win) => {
      if (!win) return undefined
      leaving = false
      win.addEventListener('keydown', key, true)
      win.addEventListener('pointermove', move)
      return () => {
        win.removeEventListener('keydown', key, true)
        win.removeEventListener('pointermove', move)
      }
    },
  )
  return (
    <div class={styles.root}>
      <header class={styles.top} data-tauri-drag-region>
        <div class={styles.lead} data-tauri-drag-region>
          <IconButton
            icon="sidebar"
            label="サイドバー"
            keys="Ctrl \"
            pressed={props.sidebarOpen}
            onClick={() => props.onSidebar(!props.sidebarOpen)}
          />
          <Show when={props.history}>
            {(h) => (
              <span class={styles.history}>
                <IconButton icon="back" label="戻る" disabled={!h().canBack} onClick={() => h().onBack()} />
                <IconButton icon="forward" label="進む" disabled={!h().canForward} onClick={() => h().onForward()} />
              </span>
            )}
          </Show>
        </div>
        <div class={styles.tabs}>{props.tabs}</div>
        <span class={styles.drag} data-tauri-drag-region />
        <WindowButtons window={props.window} />
      </header>
      <div class={styles.main}>
        <Slide open={mode() === 'pane'} from="left">
          {props.sidebar({ class: styles.pane })}
        </Slide>
        <div class={styles.body}>
          {props.children}
          <Show when={floating()}>
            <div
              ref={float}
              class={styles.float}
              data-closing={closing() || undefined}
              onAnimationEnd={(e) => {
                if (e.target === e.currentTarget && closing()) finish()
              }}
            >
              {props.sidebar({ class: styles.overlay })}
            </div>
          </Show>
          <Show when={!mode()}>
            <div
              class={styles.edge}
              aria-hidden="true"
              onPointerEnter={() => later('--delay-sidebar-open', () => setHover(true))}
              onPointerLeave={() => clearTimeout(timer)}
            />
          </Show>
          <Show when={toast.toArray().some(Boolean)}>
            <div class={styles.toast}>{toast()}</div>
          </Show>
        </div>
      </div>
    </div>
  )
}
