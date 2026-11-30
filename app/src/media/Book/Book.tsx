import { Show, createSignal } from 'solid-js'
import { splitType } from '../../model/folder'
import { type Item, thumbOf } from '../../model/library'
import { useFormats } from '../../plugins/formats'
import { Icon } from '@patchouli/ui'
import { Thumb, useItemMenu, useThumbMaking } from '../Thumb/Thumb'
import styles from './Book.module.css'

export interface BookProps {
  item: Item
  /** false なら、右クリックしてもメニューを出さない。 */
  menu?: boolean
  class?: string
}

/**
 * フォルダの素材のカード。左に背を付け、表紙の画像の下に名前と種類を出す。表紙はスクリプトの thumb が描き、なければ WASM の thumbnail の画像を出す。
 * どちらもなければ、種類のアイコンと名前を表紙にする。
 */
export function Book(props: BookProps) {
  const formats = useFormats()
  const making = useThumbMaking()
  const menu = useItemMenu()
  const kind = () => formats().get(props.item.ext)
  const icon = () => kind()?.icon ?? 'folder'
  /** スクリプトが描かなかったときの素材の版。素材が変われば描かせ直す。 */
  const version = () => `${props.item.mtime ?? ''}:${props.item.thumb ?? ''}`
  const [declined, setDeclined] = createSignal<string>()
  const drawn = () => !!kind()?.scriptThumb && declined() !== version()
  const cover = () => drawn() || !!props.item.thumb || making(props.item.id)
  const onContextMenu = (e: MouseEvent) => {
    if (!menu || props.menu === false) return
    e.preventDefault()
    e.stopPropagation()
    const list = e.currentTarget instanceof Element && !!e.currentTarget.closest('[data-card]')
    menu.open(props.item.id, { x: e.clientX, y: e.clientY, list })
  }
  return (
    <span class={`${styles.root} ${props.class ?? ''}`} onContextMenu={onContextMenu}>
      <span class={styles.spine} />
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
            <Thumb {...thumbOf(props.item)} menu={false} card={props.item} onDecline={() => setDeclined(version())} />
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
