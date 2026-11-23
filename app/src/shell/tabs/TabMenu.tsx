import type { IconName } from '../../ui/Icon/Icon'
import { Menu } from '../../ui/Menu/Menu'
import type { SplitSide } from '../split/split'

export type TabAction = SplitSide | 'window'

const ITEMS: Record<TabAction, { icon: IconName; label: string }> = {
  right: { icon: 'splitRight', label: '右に分割' },
  down: { icon: 'splitDown', label: '下に分割' },
  window: { icon: 'external', label: '別のウィンドウで開く' },
}

export interface TabMenuProps {
  x: number
  y: number
  actions: TabAction[]
  onAction: (a: TabAction) => void
  onClose: () => void
}

/** タブを右クリックしたときのメニュー。 */
export function TabMenu(props: TabMenuProps) {
  return (
    <Menu
      open
      at={{ x: props.x, y: props.y }}
      label="タブ"
      items={props.actions.map((a) => ({ ...ITEMS[a], onSelect: () => props.onAction(a) }))}
      onClose={props.onClose}
    />
  )
}
