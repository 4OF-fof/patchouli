import { coverPage } from '../../media/WebPage/layer'
import type { IconName } from '../../ui/Icon/Icon'
import { Menu } from '../../ui/Menu/Menu'
import type { PaneDir, Rect } from './split'
import styles from './PaneMenu.module.css'

const ITEMS: Record<PaneDir, { icon: IconName; label: string }> = {
  left: { icon: 'back', label: '左に移動' },
  right: { icon: 'chevron', label: '右に移動' },
  up: { icon: 'chevronUp', label: '上に移動' },
  down: { icon: 'chevronDown', label: '下に移動' },
}

export interface PaneMove {
  dir: PaneDir
  /** 入れ替える先のペインのタブ。 */
  to: number
}

export interface PaneMenuProps {
  x: number
  y: number
  moves: PaneMove[]
  /** 項目にフォーカスしているあいだ、入れ替える先のペイン。外れたら undefined。 */
  onPreview: (to: number | undefined) => void
  onMove: (to: number) => void
  onClose: () => void
}

/** 分割したペインの、何もないところを右クリックしたときのメニュー。動かせる向きだけを出す。 */
export function PaneMenu(props: PaneMenuProps) {
  return (
    <Menu
      open
      at={{ x: props.x, y: props.y }}
      label="ペイン"
      items={props.moves.map((m) => ({
        ...ITEMS[m.dir],
        onSelect: () => props.onMove(m.to),
        onPreview: (shown: boolean) => props.onPreview(shown ? m.to : undefined),
      }))}
      onClose={props.onClose}
    />
  )
}

const pct = (v: number) => `${v * 100}%`

/** 入れ替える先や落とす先のペインに重ねる、半透明の印。ペインと同じ親に置き、外のページより前に出す。 */
export function PaneHint(props: { rect: Rect }) {
  return (
    <div
      ref={coverPage}
      class={styles.hint}
      style={{
        left: pct(props.rect.x),
        top: pct(props.rect.y),
        width: pct(props.rect.w),
        height: pct(props.rect.h),
      }}
    />
  )
}
