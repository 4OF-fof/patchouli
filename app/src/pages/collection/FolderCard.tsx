import { For } from 'solid-js'
import { Thumb, type ThumbProps } from '../../media/Thumb/Thumb'
import { middleClick } from '../../shell/tabs/newTab'
import { Icon, type IconName } from '../../ui/Icon/Icon'
import styles from './FolderCard.module.css'

export interface FolderCardProps {
  name: string
  count: number
  /** 件数の代わりに出すもの。件数が分からないアーカイブのサイズなど */
  meta?: string
  /** 表紙に並べる 3 件まで */
  faces: ThumbProps[]
  /** 一覧の段の高さ（px）。表紙の大きさをこれに合わせる */
  size: number
  /** アーカイブは box */
  icon?: IconName
  onOpen: () => void
}

/** フォルダ（グループ）とアーカイブのカード。中の項目を 3 件まで表紙に並べる。 */
export function FolderCard(props: FolderCardProps) {
  const open = () => props.onOpen()
  const h = () => Math.round(props.size * 0.85)
  return (
    <button
      type="button"
      class={styles.root}
      style={{ '--folder-h': `${h()}px`, '--folder-w': `${Math.round(h() * 1.83)}px` }}
      data-card
      onClick={open}
      {...middleClick(open)}
    >
      <span class={styles.faces} aria-hidden="true">
        <For each={[0, 1, 2]}>
          {(i) => <span class={styles.face}>{props.faces[i] && <Thumb {...props.faces[i]} menu={false} />}</span>}
        </For>
      </span>
      <span class={styles.foot}>
        <Icon name={props.icon ?? 'folder'} size={15} class={styles.icon} />
        <span class={styles.name}>{props.name}</span>
        <span class={styles.count}>{props.meta ?? `${props.count} 件`}</span>
      </span>
    </button>
  )
}
