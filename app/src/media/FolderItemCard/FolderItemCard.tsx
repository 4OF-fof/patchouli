import { Show, createSignal } from 'solid-js'
import { splitType } from '../../model/folder'
import { type Item, thumbOf } from '../../model/library'
import { useFormats } from '../../plugins/formats'
import { Icon, isElement } from '@patchouli/ui'
import { Thumb, cardKey, useCardScript, useItemMenu, useThumbMaking } from '../Thumb/Thumb'
import styles from './FolderItemCard.module.css'

export interface FolderItemCardProps {
  item: Item
  /** false なら、右クリックしてもメニューを出さない。 */
  menu?: boolean
  class?: string
}

/**
 * フォルダの素材のカード。中身はスクリプトの thumb が描く。
 * 描かなければ、WASM の thumbnail の画像を表紙にして名前と種類を添え、それもなければ種類のアイコンと名前を出す。
 */
export function FolderItemCard(props: FolderItemCardProps) {
  const formats = useFormats()
  const making = useThumbMaking()
  const menu = useItemMenu()
  const script = useCardScript()
  const kind = () => formats().get(props.item.ext)
  const icon = () => kind()?.icon ?? 'folder'
  const [declined, setDeclined] = createSignal<string>()
  const drawn = () => !!script(props.item) && declined() !== cardKey(props.item)
  const cover = () => !!props.item.thumb || making(props.item.id)
  const onContextMenu = (e: MouseEvent) => {
    if (!menu || props.menu === false) return
    e.preventDefault()
    e.stopPropagation()
    const list = isElement(e.currentTarget) && !!e.currentTarget.closest('[data-card]')
    menu.open(props.item.id, { x: e.clientX, y: e.clientY, list })
  }
  return (
    <Show
      when={drawn()}
      fallback={
        <span class={`${styles.root} ${props.class ?? ''}`} onContextMenu={onContextMenu}>
          <span class={styles.page}>
            <Show
              when={cover()}
              fallback={
                <span class={styles.blank}>
                  <Icon name={icon()} size={24} />
                  <span class={styles.title}>{props.item.name}</span>
                </span>
              }
            >
              <span class={styles.cover}>
                <Thumb {...thumbOf(props.item)} menu={false} />
              </span>
              <span class={styles.name}>{props.item.name}</span>
            </Show>
            <span class={styles.kind}>
              <Icon name={icon()} size={12} />
              <span class={styles.ell}>{kind()?.name ?? splitType(props.item.ext).kind}</span>
            </span>
          </span>
        </span>
      }
    >
      <Thumb
        {...thumbOf(props.item)}
        menu={props.menu}
        class={props.class}
        card={props.item}
        onDecline={() => setDeclined(cardKey(props.item))}
      />
    </Show>
  )
}
