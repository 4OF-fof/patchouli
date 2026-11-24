import { IconButton } from '../../ui/Button/IconButton'
import { useOverlay } from '../overlay'

export interface SortOption<T extends string> {
  value: T
  label: string
}

export interface SortButtonProps<T extends string> {
  options: SortOption<T>[]
  value: T
  onChange: (value: T) => void
}

/** 帯に置く並び順のボタン。押すと並び順を選ぶメニューを出す。 */
export function SortButton<T extends string>(props: SortButtonProps<T>) {
  const overlay = useOverlay()
  const current = () => props.options.find((o) => o.value === props.value)?.label ?? ''
  const open = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    overlay.menu({
      label: '並び順',
      anchor: e.currentTarget,
      items: props.options.map((o) => ({
        label: o.label,
        checked: o.value === props.value,
        onSelect: () => props.onChange(o.value),
      })),
    })
  return <IconButton icon="sort" label={`並び順：${current()}`} aria-haspopup="menu" onClick={open} />
}
