import { Show, children, createEffect, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { IconButton } from '../../ui/Button/IconButton'
import { Icon } from '../../ui/Icon/Icon'
import { Kbd } from '../../ui/Kbd/Kbd'
import { delayOf } from '../../ui/tokens'
import type { WindowControls } from '../../window/controls'
import { useHost } from '../../window/host'
import { relayed } from '../../window/viewport'
import { WindowButtons } from './WindowButtons'
import styles from './Frame.module.css'

/** サイドバーの置き方に合わせて、Frame が中身に渡すもの。 */
export interface SidebarSlot {
  pinned: boolean
  class: string
  ref: (el: HTMLElement) => void
  /** 行き先を選んだとき。重ねているときは閉じる */
  done: () => void
  /** 重ねているときだけ渡す */
  onClose?: () => void
}

export interface FrameProps {
  /** 上の列に並べるタブ */
  tabs: JSX.Element
  sidebar: (slot: SidebarSlot) => JSX.Element
  sidebarOpen: boolean
  pinned: boolean
  onSidebar: (open: boolean) => void
  onSearch: () => void
  window?: WindowControls
  toast?: JSX.Element
  children?: JSX.Element
}

/** pane は固定したとき、overlay はボタンで開いたとき、hover は左端にカーソルを合わせたとき */
type Mode = 'pane' | 'overlay' | 'hover'

/** 窓の骨組み。上の列にタブと検索、その下にサイドバーと page を置く。 */
export function Frame(props: FrameProps) {
  const host = useHost()
  const toast = children(() => props.toast)
  const [hover, setHover] = createSignal(false)
  const mode = (): Mode | undefined =>
    props.sidebarOpen ? (props.pinned ? 'pane' : 'overlay') : hover() ? 'hover' : undefined
  const floating = () => mode() === 'overlay' || mode() === 'hover'
  let side: HTMLElement | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const later = (name: `--delay-${string}`, f: () => void) => {
    clearTimeout(timer)
    timer = setTimeout(f, delayOf(host().doc.documentElement, name))
  }
  onCleanup(() => clearTimeout(timer))
  const close = () => {
    clearTimeout(timer)
    setHover(false)
    if (!props.pinned && props.sidebarOpen) props.onSidebar(false)
  }
  createEffect(
    () => props.sidebarOpen,
    (open) => {
      if (open) setHover(false)
    },
  )
  createEffect(
    () => mode() === 'overlay',
    (open) => {
      if (open) side?.focus()
    },
  )
  // 重ねているあいだは、page より先に Esc を受けて閉じる。別のウィンドウから本体に送られてきたものは受けない
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || relayed.has(e)) return
    e.preventDefault()
    close()
  }
  createEffect(
    () => floating() && host().win,
    (win) => {
      if (!win) return undefined
      win.addEventListener('keydown', key, true)
      return () => win.removeEventListener('keydown', key, true)
    },
  )
  const slot = (cls: string): SidebarSlot => ({
    pinned: props.pinned,
    class: cls,
    ref: (el) => (side = el),
    done: () => {
      if (floating()) close()
    },
    onClose: mode() === 'pane' ? undefined : close,
  })
  return (
    <div class={styles.root}>
      <header class={styles.top} data-tauri-drag-region>
        <IconButton
          icon="sidebar"
          label="サイドバー"
          keys="Ctrl \"
          class={styles.sideButton}
          pressed={props.sidebarOpen}
          onClick={() => props.onSidebar(!props.sidebarOpen)}
        />
        <div class={styles.tabs}>{props.tabs}</div>
        <span class={styles.drag} data-tauri-drag-region />
        <button type="button" class={styles.search} onClick={() => props.onSearch()}>
          <Icon name="search" size={14} />
          <span class={styles.searchLabel}>検索・移動</span>
          <Kbd keys="Ctrl P" />
        </button>
        <WindowButtons window={props.window} />
      </header>
      <div class={styles.main}>
        <Show when={mode() === 'pane'}>{props.sidebar(slot(styles.pane))}</Show>
        <div class={styles.body}>
          {props.children}
          <Show when={mode() === 'overlay'}>
            <div class={styles.scrim} aria-hidden="true" onClick={close} />
          </Show>
          <Show when={floating()}>
            <div
              class={styles.float}
              onPointerEnter={() => clearTimeout(timer)}
              onPointerLeave={() => {
                if (mode() === 'hover') later('--delay-hover-close', () => setHover(false))
              }}
            >
              {props.sidebar(slot(styles.overlay))}
            </div>
          </Show>
          <Show when={!mode()}>
            <div
              class={styles.edge}
              aria-hidden="true"
              onPointerEnter={() => later('--delay-hover-open', () => setHover(true))}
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
