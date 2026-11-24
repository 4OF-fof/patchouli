import { Show, createSignal, omit, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon } from '../../../ui/Icon/Icon'
import { PinToggle } from '../../controls/PinToggle/PinToggle'
import { middleClick } from '../../../shell/tabs/newTab'
import { useSelectArea } from '../../../media/Selection/Selection'
import { Thumb, type ThumbProps } from '../../../media/Thumb/Thumb'
import styles from './ItemCard.module.css'

export interface ItemCardProps extends Omit<ThumbProps, 'title' | 'class'> {
  name: string
  why?: string
  showName?: boolean
  ratio?: number
  pinned?: boolean
  onPin?: () => void
  onClick?: () => void
  preview?: () => JSX.Element
}

/** カーソルが通り過ぎただけのカードでは、重ねるものを作らない。 */
const HOVER_DELAY = 200

export function ItemCard(props: ItemCardProps) {
  const thumb = omit(props, 'name', 'why', 'showName', 'ratio', 'pinned', 'onPin', 'onClick', 'preview')
  const showName = () => props.showName ?? true
  const [hovered, setHovered] = createSignal(false)
  let timer = 0
  const enter = () => {
    clearTimeout(timer)
    if (props.preview) timer = window.setTimeout(() => setHovered(true), HOVER_DELAY)
  }
  const leave = () => {
    clearTimeout(timer)
    setHovered(false)
  }
  onCleanup(() => clearTimeout(timer))
  const area = useSelectArea()
  const selectable = () => !!area && !!thumb.id
  const on = () => !!area && !!thumb.id && area.sel.has(thumb.id)
  const open = () => props.onClick?.()
  const onClick = (e: MouseEvent) => (area && thumb.id ? area.click(e, thumb.id, open) : open())
  const card = () => (
    <button
      type="button"
      class={styles.root}
      aria-label={showName() ? undefined : props.name}
      style={{ '--ar': props.ratio }}
      onClick={onClick}
      {...middleClick(open)}
      onPointerEnter={enter}
      onPointerLeave={leave}
    >
      <span class={styles.thumb}>
        <Thumb {...thumb} title={props.name} selected={thumb.selected || on()} />
        <Show when={hovered() && props.preview}>{(p) => p()()}</Show>
      </span>
      {showName() && <span class={styles.nm}>{props.name}</span>}
      {props.why && <span class={styles.why}>{props.why}</span>}
    </button>
  )
  return (
    <Show when={props.onPin || selectable()} fallback={card()}>
      <div class={styles.wrap} style={{ '--ar': props.ratio }} data-select={selectable() ? thumb.id : undefined}>
        {card()}
        <Show when={props.onPin}>
          <PinToggle class={styles.pin} look="float" reveal pressed={props.pinned} onClick={() => props.onPin?.()} />
        </Show>
        <Show when={area && thumb.id}>
          {(id) => (
            <button
              type="button"
              class={styles.mark}
              role="checkbox"
              aria-checked={on() ? 'true' : 'false'}
              aria-label={`「${props.name}」を選択`}
              onClick={(e) => {
                e.stopPropagation()
                area?.click(e, id(), () => area.sel.toggle(id()))
              }}
            >
              <Icon name="check" size={12} />
            </button>
          )}
        </Show>
      </div>
    </Show>
  )
}
