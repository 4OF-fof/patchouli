import { Show, children, createEffect, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { coverPage, pagePointer } from '../../media/WebPage/layer'
import { IconButton } from '../../ui/Button/IconButton'
import { Slide } from '../../ui/Slide/Slide'
import { delayOf } from '../../ui/tokens'
import { type WindowControls, useWindowControls } from '../../window/controls'
import { useHost } from '../../window/host'
import { relayed } from '../../window/viewport'
import { WindowButtons } from './WindowButtons'
import styles from './Frame.module.css'

/** サイドバーの置き方に合わせて、Frame が中身に渡すもの。head は固定したときに上端に置く開閉のボタン。 */
export interface SidebarSlot {
  class: string
  head?: JSX.Element
}

export interface FrameProps {
  /** ない窓では、サイドバーと開閉のボタンを出さず、左上の角に start を置く */
  sidebar?: (slot: SidebarSlot) => JSX.Element
  /** 固定して左のペインに出しているか */
  sidebarOpen?: boolean
  onSidebar?: (open: boolean) => void
  start?: JSX.Element
  window?: WindowControls
  toast?: JSX.Element
  children?: JSX.Element
}

/** pane は左上のボタンで固定したとき、hover は閉じているときに左端にカーソルを合わせたとき */
type Mode = 'pane' | 'hover'

/**
 * 窓の骨組み。左にサイドバー、右に page を置く。サイドバーを閉じているときは、開閉のボタンを page の左上の角に置く。
 * 窓のボタンは page の右上の角に置き、角に来るペインには --frame-start・--frame-end でその幅を渡す。
 */
export function Frame(props: FrameProps) {
  const host = useHost()
  const fromFrame = useWindowControls()
  const toast = children(() => props.toast)
  const [hover, setHover] = createSignal(false)
  const [closing, setClosing] = createSignal(false)
  const mode = (): Mode | undefined =>
    !props.sidebar ? undefined : props.sidebarOpen ? 'pane' : hover() ? 'hover' : undefined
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
  // 滑り込んでいるあいだも、開き終えた位置で見る
  const inFloat = (x: number, y: number) => {
    const p = float?.offsetParent?.getBoundingClientRect()
    if (!float || !p) return false
    const top = p.top + float.offsetTop
    return x <= p.left + float.offsetLeft + float.offsetWidth && y >= top && y <= top + float.offsetHeight
  }
  const at = (x: number, y: number) => {
    if (closing()) return
    if (inFloat(x, y)) {
      leaving = false
      clearTimeout(timer)
    } else if (!leaving) {
      leaving = true
      later('--delay-hover-close', close)
    }
  }
  const move = (e: PointerEvent) => at(e.clientX, e.clientY)
  // 外のページの上や窓の外に出ると pointermove が来なくなるので、本体の画面から出たときも離れたとみなす
  const out = (e: PointerEvent) => {
    if (e.relatedTarget || closing() || leaving) return
    leaving = true
    later('--delay-hover-close', close)
  }
  createEffect(
    () => floating() && host().win,
    (win) => {
      if (!win) return undefined
      leaving = false
      win.addEventListener('keydown', key, true)
      win.addEventListener('pointermove', move)
      win.addEventListener('pointerout', out)
      return () => {
        win.removeEventListener('keydown', key, true)
        win.removeEventListener('pointermove', move)
        win.removeEventListener('pointerout', out)
      }
    },
  )
  // 窓が画面の左端にないと、カーソルは左端の要素に留まらずに窓の外へ抜けるので、左へ抜けたらすぐに開く。
  // 抜けたときの位置が端から少し離れて届くこともあるので、左端の要素の倍の幅まで見る
  let edge: HTMLDivElement | undefined
  const away = (e: PointerEvent) => {
    if (e.relatedTarget || mode()) return
    const r = edge?.getBoundingClientRect()
    if (r && e.clientX < r.left + r.width * 2 && e.clientY >= r.top && e.clientY < r.bottom) {
      clearTimeout(timer)
      setHover(true)
    }
  }
  createEffect(
    () => !!props.sidebar && !mode() && host().win,
    (win) => {
      if (!win) return undefined
      win.addEventListener('pointerout', away)
      return () => win.removeEventListener('pointerout', away)
    },
  )
  // 外のページの上では左端の要素にカーソルの出入りが届かないので、カーソルの位置で見る
  let opening = false
  createEffect(pagePointer, (p) => {
    if (p && floating()) return at(p.x, p.y)
    const r = p && !mode() ? edge?.getBoundingClientRect() : undefined
    const inside = !!p && !!r && p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom
    if (inside && !opening) {
      opening = true
      later('--delay-sidebar-open', () => {
        opening = false
        setHover(true)
      })
    } else if (!inside && opening) {
      opening = false
      clearTimeout(timer)
    }
  })
  const toggle = () => (
    <IconButton
      icon="sidebar"
      label="サイドバー"
      keys="Ctrl \"
      pressed={props.sidebarOpen}
      onClick={() => props.onSidebar?.(!props.sidebarOpen)}
    />
  )
  const buttons = () => !!(props.window ?? fromFrame)
  return (
    <div class={styles.root} data-pinned={mode() === 'pane' || undefined} data-buttons={buttons() || undefined}>
      <Show when={props.sidebar}>
        {(sidebar) => (
          <Slide open={mode() === 'pane'} from="left">
            {sidebar()({ class: styles.pane, head: toggle() })}
          </Slide>
        )}
      </Show>
      <div class={styles.body}>
        {props.children}
        <Show when={mode() !== 'pane'}>
          <div class={styles.start} data-tauri-drag-region>
            {props.sidebar ? toggle() : props.start}
          </div>
        </Show>
        <Show when={buttons()}>
          <div class={styles.end}>
            <WindowButtons window={props.window} />
          </div>
        </Show>
        <Show when={floating()}>
          <div
            ref={(e) => {
              float = e
              if (host().main) coverPage(e)
            }}
            class={styles.float}
            data-closing={closing() || undefined}
            onAnimationEnd={(e) => {
              if (e.target === e.currentTarget && closing()) finish()
            }}
          >
            {props.sidebar?.({ class: styles.overlay })}
          </div>
        </Show>
        <Show when={props.sidebar && !mode()}>
          <div
            ref={edge}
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
  )
}
