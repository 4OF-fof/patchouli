import { For, Show } from 'solid-js'
import { Icon } from '../../../ui/Icon/Icon'
import { middleClick } from '../../../shell/tabs/newTab'
import { Thumb, type ThumbProps } from '../../../media/Thumb/Thumb'
import styles from './GroupCard.module.css'

export interface GroupCardProps {
  name: string
  count: number
  /** 重ねて見せる中身。先頭がいちばん手前で、3 件まで使う */
  faces: ThumbProps[]
  ratio?: number
  onClick?: () => void
}

/** ratio を省いたときの縦横比。 */
export const GROUP_RATIO = 1.25

/** 奥から順に描く */
const DEPTHS = [2, 1, 0] as const

/** グループを、中身のサムネイルを重ねた束として見せる。後ろの 2 枚は上の縁だけをのぞかせる。 */
export function GroupCard(props: GroupCardProps) {
  return (
    <button
      type="button"
      class={styles.root}
      style={{ '--ar': props.ratio ?? GROUP_RATIO }}
      onClick={() => props.onClick?.()}
      {...middleClick(() => props.onClick?.())}
    >
      <span class={styles.stack}>
        <For keyed={false} each={DEPTHS}>
          {(d) => {
            const face = () => props.faces[d()]
            return (
              <Show when={face()}>
                {(f) => <Thumb {...f()} menu={false} class={`${styles.layer} ${styles[`d${d()}`]}`} />}
              </Show>
            )
          }}
        </For>
      </span>
      <span class={styles.nm}>
        <Icon name="group" size={13} withText />
        <span class={styles.name}>{props.name}</span>
        <span class={styles.count}>{props.count} 件</span>
      </span>
    </button>
  )
}
