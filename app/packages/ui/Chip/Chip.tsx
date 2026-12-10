import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon } from '../Icon/Icon'
import styles from './Chip.module.css'

export interface ChipProps {
  /**
   * tag：タグ（「# 配色」）、candidate：候補のタグと「＋ 追加」、folder：フォルダ、warn：注意を促すもの（本体と同じ権限など）、
   * state：状態（漢字 2〜3 字）、permission：権限、error：エラーの状態、action：札と並べる操作（「絞り込みを解除」など）
   */
  kind: 'tag' | 'candidate' | 'folder' | 'warn' | 'state' | 'permission' | 'error' | 'action'
  /** 押せる札にする */
  onClick?: () => void
  /** 外せる札にする。removeLabel は「「配色」を削除」のように書く */
  onRemove?: () => void
  removeLabel?: string
  class?: string
  children: JSX.Element
}

export function Chip(props: ChipProps) {
  const cls = () => [styles.chip, styles[props.kind], props.class]
  return (
    <Show
      when={!props.onRemove && props.onClick}
      fallback={
        <span class={cls()}>
          <Show when={props.onClick} fallback={props.children}>
            {(click) => (
              <button type="button" class={styles.label} onClick={() => click()()}>
                {props.children}
              </button>
            )}
          </Show>
          <Show when={props.onRemove}>
            {(remove) => (
              <button type="button" class={styles.remove} aria-label={props.removeLabel} onClick={() => remove()()}>
                <Icon name="close" size={12} />
              </button>
            )}
          </Show>
        </span>
      }
    >
      {(click) => (
        <button type="button" class={[...cls(), styles.button]} onClick={() => click()()}>
          {props.children}
        </button>
      )}
    </Show>
  )
}
