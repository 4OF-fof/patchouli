import { Icon, type IconRef } from '@patchouli/ui'
import { dragTab } from './row'
import styles from './TabGrip.module.css'

export interface TabGripProps {
  icon: IconRef
  label: string
  /** 運んでいるあいだの位置（画面の上の位置）。運ぶのをやめたら undefined */
  onAway: (at: { x: number; y: number } | undefined) => void
  /** 離した位置（画面の上の位置） */
  onDropAway: (x: number, y: number) => void
}

/** タブの列を持たない窓に置く、タブのつまみ。ほかの窓へドラッグして、そこのタブの列やペインの横に動かす。 */
export function TabGrip(props: TabGripProps) {
  let list!: HTMLDivElement
  return (
    <div ref={list} class={styles.root}>
      <div
        class={styles.grip}
        data-tab
        role="img"
        aria-label={`${props.label}（ドラッグで元のウィンドウに戻す）`}
        data-tip="ドラッグで元のウィンドウに戻す"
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
        <Icon name={props.icon} size={16} />
      </div>
    </div>
  )
}
