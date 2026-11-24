import { Show, onCleanup, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { IconButton } from '../../ui/Button/IconButton'
import { coverPage } from '../../media/WebPage/layer'
import type { SplitSide } from '../split/split'
import styles from './Peek.module.css'

export interface PeekProps {
  label: string
  onExpand?: () => void
  /** あれば、分割して横か下に開くボタンを出す。 */
  onSplit?: (side: SplitSide) => void
  /** あれば、既定のブラウザで開くボタンを一番下に出す。 */
  onOpenDefault?: () => void
  onClose: () => void
  children?: JSX.Element
}

export function Peek(props: PeekProps) {
  let panel!: HTMLDivElement
  // 中の入力欄や一覧が Esc を使ったときは閉じない
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
    e.preventDefault()
    props.onClose()
  }
  onSettled(() => {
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
