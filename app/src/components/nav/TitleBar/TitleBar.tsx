import { type Accessor, Show, createContext, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'
import styles from './TitleBar.module.css'

export interface WindowControls {
  maximized: Accessor<boolean>
  onMinimize: () => void
  onToggleMaximize: () => void
  onClose: () => void
}

const WindowContext = createContext<WindowControls | null>(null)
export const WindowProvider = WindowContext
export const useWindowControls = () => useContext(WindowContext)

export interface TitleBarProps {
  children?: JSX.Element
  end?: JSX.Element
  window?: WindowControls
}

export function TitleBar(props: TitleBarProps) {
  const fromFrame = useWindowControls()
  const win = () => props.window ?? fromFrame
  return (
    <header class={styles.root} data-tauri-drag-region>
      <div class={styles.start}>{props.children}</div>
      <span class={styles.drag} data-tauri-drag-region />
      {props.end}
      <Show when={win()}>
        {(w) => (
          <div class={styles.buttons}>
            <button type="button" aria-label="最小化" onClick={() => w().onMinimize()}>
              <svg viewBox="0 0 10 10" aria-hidden="true">
                <path d="M0 5.5h10" />
              </svg>
            </button>
            <button
              type="button"
              aria-label={w().maximized() ? '元に戻す' : '最大化'}
              onClick={() => w().onToggleMaximize()}
            >
              <svg viewBox="0 0 10 10" aria-hidden="true">
                <Show when={w().maximized()} fallback={<rect x="0.5" y="0.5" width="9" height="9" />}>
                  <rect x="0.5" y="2.5" width="7" height="7" />
                  <path d="M2.5 2.5v-2h7v7h-2" />
                </Show>
              </svg>
            </button>
            <button type="button" class={styles.close} aria-label="閉じる" onClick={() => w().onClose()}>
              <svg viewBox="0 0 10 10" aria-hidden="true">
                <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
              </svg>
            </button>
          </div>
        )}
      </Show>
    </header>
  )
}
