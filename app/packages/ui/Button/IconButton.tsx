import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconName } from '../Icon/Icon'
import { ariaBool } from '../aria'
import styles from './IconButton.module.css'

export interface IconButtonProps extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: IconName
  /** aria-label とツールチップに出す名前 */
  label: string
  /** ツールチップで名前に添えるショートカット。「Ctrl \」のように書く */
  keys?: string
  /** 押した状態を持つボタンのとき */
  pressed?: boolean
  /** 押した状態を、背景でなくアイコンの塗りで示す。ピン留めのように、表示の切り替えでなく項目の状態を表すとき */
  fill?: boolean
  size?: 'md' | 'sm'
}

export function IconButton(props: IconButtonProps) {
  const rest = omit(props, 'icon', 'label', 'keys', 'pressed', 'fill', 'size', 'class', 'type')
  return (
    <button
      type={props.type ?? 'button'}
      {...rest}
      aria-label={props.label}
      aria-pressed={ariaBool(props.pressed)}
      data-tip={props.keys ? `${props.label}（${props.keys}）` : props.label}
      class={[styles.root, { [styles.sm]: props.size === 'sm', [styles.fill]: props.fill }, props.class]}
    >
      <Icon name={props.icon} size={props.size === 'sm' ? 16 : 18} />
    </button>
  )
}
