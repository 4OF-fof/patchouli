import { Show } from 'solid-js'
import { type WindowControls, useWindowControls } from '../../window/controls'
import styles from './WindowButtons.module.css'

/** OS の枠を外した窓の、最小化・最大化・閉じるのボタン。Web では出さない。 */
export function WindowButtons(props: { window?: WindowControls }) {
  const fromFrame = useWindowControls()
  return (
    <Show when={props.window ?? fromFrame}>
      {(w) => (
        <div class={styles.root}>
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
  )
}
