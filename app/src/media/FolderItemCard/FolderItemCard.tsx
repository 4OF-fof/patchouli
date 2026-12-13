import { Show } from 'solid-js'
import { splitType } from '../../model/folder'
import { type Item, thumbOf } from '../../model/library'
import { useFormats } from '../../model/format'
import { Icon } from '@patchouli/ui'
import { Thumb, useItemContextMenu, useThumbMaking } from '../Thumb/Thumb'
import styles from './FolderItemCard.module.css'

export interface FolderItemCardProps {
  item: Item
  /** false なら、右クリックしてもメニューを出さない。 */
  menu?: boolean
  class?: string
}

/** フォルダの素材のカード。WASM の thumbnail の画像を表紙にして名前と種類を添え、なければ種類のアイコンと名前を出す。 */
export function FolderItemCard(props: FolderItemCardProps) {
  const formats = useFormats()
  const making = useThumbMaking()
  const openMenu = useItemContextMenu()
  const kind = () => formats().get(props.item.ext)
  const icon = () => kind()?.icon ?? 'folder'
  const cover = () => !!props.item.thumb || making(props.item.id)
  const onContextMenu = (e: MouseEvent) => {
    if (props.menu !== false) openMenu(props.item.id, e)
  }
  return (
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
  )
}
