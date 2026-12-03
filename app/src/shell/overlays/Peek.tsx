import { Show, createSignal, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { IconButton, eachHost, useKeys, winOf } from '@patchouli/ui'
import { enter, leave, onChange, useLeave } from '@patchouli/motion'
import { BandSlotsProvider, type SplitSide } from '@patchouli/frame'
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
let pressed: { x: number; y: number; at: number; win: Window } | undefined
eachHost(({ win }) => {
  const press = (e: PointerEvent) => {
    pressed = { x: e.clientX, y: e.clientY, at: e.timeStamp, win }
  }
  win.addEventListener('pointerdown', press, { capture: true, passive: true })
  return () => win.removeEventListener('pointerdown', press, { capture: true })
})
const PRESS_FRESH = 1000

export function Peek(props: PeekProps) {
  let root!: HTMLDivElement
  let panel!: HTMLDivElement
  let tools!: HTMLDivElement
  const [infoAt, setInfoAt] = createSignal<HTMLElement>()
  const leaving = useLeave(() => root)
  const show = (on: boolean) => {
    const go = on ? enter : leave
    go(root, 'fade')
    go(panel, 'expand')
    go(tools, 'fade')
  }
  // 広げている途中の見た目の位置でなく、置いた位置から求める
  const grow = () => {
    const p =
      pressed && pressed.win === winOf(panel) && performance.now() - pressed.at < PRESS_FRESH ? pressed : undefined
    const ov = panel.offsetParent?.getBoundingClientRect()
    if (!p || !ov) return
    panel.style.transformOrigin = `${p.x - ov.left - panel.offsetLeft}px ${p.y - ov.top - panel.offsetTop}px`
  }
  // page の層はあとに置いたものから受ける。中の画面より先に置き、中の画面が使わなかった Esc で閉じる
  useKeys({ Escape: () => props.onClose() }, { typing: true })
  onSettled(() => {
    grow()
    panel.focus()
    show(true)
  })
  onChange(leaving, (on) => show(!on))
  return (
    <div
      ref={root}
      data-cover
      class={styles.ov}
      data-leaving={leaving() || undefined}
      role="presentation"
      onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}
    >
      <div ref={panel} class={styles.panel} role="dialog" aria-label={props.label} tabindex={-1}>
        <BandSlotsProvider
          value={{ meta: () => undefined, tools: () => undefined, info: { at: infoAt, class: styles.tool } }}
        >
          {props.children}
        </BandSlotsProvider>
      </div>
      <div ref={tools} class={styles.tools}>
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
        <div ref={setInfoAt} class={styles.info} />
      </div>
    </div>
  )
}
