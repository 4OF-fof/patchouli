import { Show, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useSelectArea } from '../../media/Selection/Selection'
import { Thumb } from '../../media/Thumb/Thumb'
import { type Item, thumbOf } from '../../model/library'
import { middleClick } from '../../shell/tabs/newTab'
import { Icon } from '../../ui/Icon/Icon'
import styles from './Tile.module.css'

export interface TileProps {
  item: Item
  /** 段の高さ（px）。ノートの抜粋の長さを決める */
  size: number
  onOpen: () => void
  /** カーソルを合わせて少し待つと重ねるもの（動画の再生など） */
  preview?: () => JSX.Element
  /** カーソルを合わせたとき・離れたとき。情報のポップオーバーを出す */
  onHover?: (el: HTMLElement, on: boolean) => void
}

/** カーソルが通り過ぎただけのカードでは、重ねるものを作らない */
const PREVIEW_DELAY = 200

const excerptSize = (px: number) => (px < 120 ? 'S' : px < 180 ? 'M' : 'L')

/** 一覧のカード。サムネイルだけを出し、名前は読み上げとツールチップで伝える。 */
export function Tile(props: TileProps) {
  const area = useSelectArea()
  const id = () => props.item.id
  const on = () => !!area?.sel.has(id())
  const [hovered, setHovered] = createSignal(false)
  let timer = 0
  const enter = (e: PointerEvent & { currentTarget: HTMLDivElement }) => {
    clearTimeout(timer)
    if (props.preview) timer = window.setTimeout(() => setHovered(true), PREVIEW_DELAY)
    props.onHover?.(e.currentTarget, true)
  }
  const leave = (e: PointerEvent & { currentTarget: HTMLDivElement }) => {
    clearTimeout(timer)
    setHovered(false)
    props.onHover?.(e.currentTarget, false)
  }
  onCleanup(() => clearTimeout(timer))
  const open = () => props.onOpen()
  return (
    <div
      class={styles.root}
      style={{ '--ar': props.item.ratio }}
      data-select={id()}
      data-selected={on() || undefined}
      onPointerEnter={enter}
      onPointerLeave={leave}
      onPointerDown={(e) => e.button === 2 && leave(e)}
    >
      <button
        type="button"
        class={styles.open}
        data-card
        aria-label={props.item.name}
        onClick={(e) => (area ? area.click(e, id(), open) : open())}
        {...middleClick(open)}
      >
        <Thumb {...thumbOf(props.item, excerptSize(props.size))} title={props.item.name} />
        <Show when={hovered() && props.preview}>{(p) => p()()}</Show>
      </button>
      <Show when={area}>
        <button
          type="button"
          class={styles.mark}
          role="checkbox"
          tabindex={-1}
          aria-checked={on() ? 'true' : 'false'}
          aria-label={`「${props.item.name}」を選択`}
          onClick={(e) => area?.click(e, id(), () => area.sel.toggle(id()))}
        >
          <Icon name="check" size={12} />
        </button>
      </Show>
    </div>
  )
}
