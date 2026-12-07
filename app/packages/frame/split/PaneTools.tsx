import { Icon } from '@patchouli/ui'
import { dragTab } from '../tabs/row'
import styles from './PaneTools.module.css'

export interface PaneToolsProps {
  /** 運んでいるあいだの位置（画面の上の位置）。運ぶのをやめたら undefined */
  onAway: (at: { x: number; y: number } | undefined) => void
  /** 離した位置（画面の上の位置） */
  onDropAway: (x: number, y: number) => void
  onUnsplit: () => void
  onClose: () => void
}

/** 分割したペインの上端に出す、ペインを運ぶつまみ・分割を解除するボタン・閉じるボタン。 */
export function PaneTools(props: PaneToolsProps) {
  let list!: HTMLDivElement
  return (
    <div ref={list} class={styles.root}>
      <div
        class={styles.grip}
        data-tab
        role="img"
        aria-label="ペインを移動"
        data-tip="ドラッグでペインを移動"
        onPointerDown={(e) =>
          dragTab(e, 0, list, 'x', {
            onDrag: () => {},
            onDrop: () => {},
            onAway: props.onAway,
            onDropAway: props.onDropAway,
            carry: true,
            bounded: true,
          })
        }
      >
        <Icon name="handle" size={14} />
      </div>
      <button
        type="button"
        class={styles.button}
        aria-label="分割を解除"
        data-tip="分割を解除"
        onClick={() => props.onUnsplit()}
      >
        <Icon name="expand" size={14} />
      </button>
      <button
        type="button"
        class={styles.button}
        aria-label="ペインを閉じる"
        data-tip="ペインを閉じる"
        onClick={() => props.onClose()}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  )
}
