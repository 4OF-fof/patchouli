import { Show, onCleanup, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { IconButton } from '@patchouli/ui'
import { coverPage } from '../../media/WebPage/layer'
import type { SplitSide } from '@patchouli/frame'
import styles from './Peek.module.css'

export interface PeekProps {
  label: string
  /** あれば、1 つ前の画面に戻るボタンを出す。 */
  onBack?: () => void
  onExpand?: () => void
  /** あれば、分割して横か下に開くボタンを出す。 */
  onSplit?: (side: SplitSide) => void
  /** あれば、既定のブラウザで開くボタンを一番下に出す。 */
  onOpenDefault?: () => void
  onClose: () => void
  children?: JSX.Element
}

// Peek はリンクやメニューのクリックから開くので、直前に押した位置を覚えておき、そこから広げて出す
let pressed: { x: number; y: number; at: number } | undefined
window.addEventListener(
  'pointerdown',
  (e) => {
    pressed = { x: e.clientX, y: e.clientY, at: e.timeStamp }
  },
  { capture: true, passive: true },
)
const PRESS_FRESH = 1000

export function Peek(props: PeekProps) {
  let panel!: HTMLDivElement
  // 広げている途中の見た目の位置でなく、置いた位置から求める
  const grow = () => {
    const p = pressed && performance.now() - pressed.at < PRESS_FRESH ? pressed : undefined
    const ov = panel.offsetParent?.getBoundingClientRect()
    if (!p || !ov) return
    panel.style.transformOrigin = `${p.x - ov.left - panel.offsetLeft}px ${p.y - ov.top - panel.offsetTop}px`
  }
  // 中の入力欄や一覧が Esc を使ったときは閉じない
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
    e.preventDefault()
    props.onClose()
  }
  onSettled(() => {
    grow()
    panel.focus()
    window.addEventListener('keydown', onKey)
  })
  onCleanup(() => window.removeEventListener('keydown', onKey))
  return (
    <div
      ref={coverPage}
      class={styles.ov}
      role="presentation"
      onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}
    >
      <div ref={panel} class={styles.panel} role="dialog" aria-label={props.label} tabindex={-1}>
        {props.children}
      </div>
      <div class={styles.tools}>
        <IconButton class={styles.tool} icon="close" label="閉じる" onClick={() => props.onClose()} />
        <Show when={props.onBack}>
          {(back) => <IconButton class={styles.tool} icon="back" label="戻る" onClick={() => back()()} />}
        </Show>
        <Show when={props.onExpand}>
          {(expand) => (
            <IconButton class={styles.tool} icon="fullscreen" label="新しいタブで開く" onClick={() => expand()()} />
          )}
        </Show>
        <Show when={props.onSplit}>
          {(split) => (
            <>
              <IconButton class={styles.tool} icon="splitRight" label="右に分割" onClick={() => split()('right')} />
              <IconButton class={styles.tool} icon="splitDown" label="下に分割" onClick={() => split()('down')} />
            </>
          )}
        </Show>
        <Show when={props.onOpenDefault}>
          {(open) => (
            <IconButton class={styles.tool} icon="external" label="既定のブラウザで開く" onClick={() => open()()} />
          )}
        </Show>
      </div>
    </div>
  )
}
