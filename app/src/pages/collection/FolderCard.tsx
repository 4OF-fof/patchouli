import { For, Show, createMemo } from 'solid-js'
import { type DropTarget, useDropTarget } from '@patchouli/frame'
import { Thumb, type ThumbProps } from '../../media/Thumb/Thumb'
import { type OpenIn, middleClick } from '../../shell/tabs/newTab'
import { Icon, type IconRef } from '@patchouli/ui'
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
  icon?: IconRef
  /** o は、中クリックで新しいタブに開くとき */
  onOpen: (o?: OpenIn) => void
  onMenu?: (e: MouseEvent) => void
  /** 運んだものを落とす先 */
  drop?: DropTarget
}

/** フォルダ（グループ）とアーカイブのカード。中の項目を 3 件まで、件数に合わせて空きなく表紙に並べる。 */
export function FolderCard(props: FolderCardProps) {
  const h = () => Math.round(props.size * 0.85)
  const faces = createMemo(() => props.faces.slice(0, 3))
  const drop = useDropTarget(() => props.drop)
  return (
    <button
      ref={drop.ref}
      type="button"
      class={styles.root}
      data-over={drop.over() || undefined}
      style={{ '--folder-h': `${h()}px`, '--folder-w': `${Math.round(h() * 1.83)}px` }}
      data-card
      onClick={() => props.onOpen()}
      {...middleClick((o) => props.onOpen(o))}
      onContextMenu={(e) => props.onMenu?.(e)}
    >
      <span class={styles.faces} data-n={faces().length} aria-hidden="true">
        <Show when={faces().length} fallback={<Icon name={props.icon ?? 'folder'} size={24} />}>
          <For each={faces()} keyed={false}>
            {(f) => (
              <span class={styles.face}>
                <Thumb {...f()} menu={false} />
              </span>
            )}
          </For>
        </Show>
      </span>
      <span class={styles.foot}>
        <Icon name={props.icon ?? 'folder'} size={15} class={styles.icon} />
        <span class={styles.name}>{props.name}</span>
        <span class={styles.count}>{props.meta ?? `${props.count} 件`}</span>
      </span>
    </button>
  )
}
