import { Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { FolderItemCard } from '../../media/FolderItemCard/FolderItemCard'
import { useSelectArea } from '../../media/Selection/Selection'
import { Thumb } from '../../media/Thumb/Thumb'
import { isFolderItem } from '../../model/folder'
import { type Item, thumbOf } from '../../model/library'
import { carryItems } from '../../shell/carry'
import { type OpenIn, middleClick } from '../../shell/tabs/newTab'
import { Icon, useDelay } from '@patchouli/ui'
import styles from './Tile.module.css'

export interface TileProps {
  item: Item
  /** 段の高さ（px）。ノートの抜粋の長さを決める */
  size: number
  /** o は、中クリックで新しいタブに開くとき */
  onOpen: (o?: OpenIn) => void
  /** カーソルを合わせて少し待つと重ねるもの（動画の再生など） */
  preview?: () => JSX.Element
  /** サムネイルの下に添えるもの。選んだ印はサムネイルだけを囲む */
  caption?: JSX.Element
  /** ドラッグしてフォルダへ移せる。選んでいるカードをつかんだら、選んでいる項目をすべて運ぶ */
  movable?: boolean
}

const excerptSize = (px: number) => (px < 120 ? 'S' : px < 180 ? 'M' : 'L')

/** 一覧のカード。サムネイルだけを出し、名前は読み上げとツールチップで伝える。 */
export function Tile(props: TileProps) {
  const area = useSelectArea()
  const id = () => props.item.id
  const on = () => !!area?.sel.has(id())
  const [hovered, setHovered] = createSignal(false)
  // カーソルが通り過ぎただけのカードでは、重ねるものを作らない
  const wait = useDelay()
  const enter = () => {
    wait.cancel()
    if (props.preview) wait('--delay-hover-open', () => setHovered(true))
  }
  const leave = () => {
    wait.cancel()
    setHovered(false)
  }
  const open = () => props.onOpen()
  const carry = (e: PointerEvent & { currentTarget: HTMLElement }) => {
    const face = e.currentTarget.firstElementChild
    if (!props.movable || !face) return
    carryItems(e, area?.sel.has(id()) ? area.sel.ids() : [id()], face, leave)
  }
  return (
    <div
      class={styles.root}
      style={{ '--ar': props.item.ratio }}
      data-select={id()}
      data-selected={on() || undefined}
      onPointerEnter={enter}
      onPointerLeave={leave}
      onPointerDown={(e) => e.button === 2 && leave()}
    >
      <button
        type="button"
        class={styles.open}
        data-card
        aria-label={props.item.name}
        onClick={(e) => (area ? area.click(e, id(), open) : open())}
        onPointerDown={carry}
        {...middleClick((o) => props.onOpen(o))}
      >
        <Show
          when={isFolderItem(props.item.ext)}
          fallback={
            <Thumb {...thumbOf(props.item, excerptSize(props.size))} title={props.item.name} card={props.item} />
          }
        >
          <FolderItemCard item={props.item} />
        </Show>
        <Show when={hovered() && props.preview}>{(p) => p()()}</Show>
      </button>
      {props.caption}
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
          <Icon name="check" size={12} class={styles.check} />
        </button>
      </Show>
    </div>
  )
}
