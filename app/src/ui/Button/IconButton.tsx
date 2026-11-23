import { omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconName } from '../../components/base/Icon/Icon'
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
  size?: 'md' | 'sm'
}

export function IconButton(props: IconButtonProps) {
  const rest = omit(props, 'icon', 'label', 'keys', 'pressed', 'size', 'class', 'type')
  return (
    <button
      type={props.type ?? 'button'}
      {...rest}
      aria-label={props.label}
      aria-pressed={ariaBool(props.pressed)}
      data-tip={props.keys ? `${props.label}（${props.keys}）` : props.label}
      class={[styles.root, { [styles.sm]: props.size === 'sm' }, props.class]}
    >
      <Icon name={props.icon} size={props.size === 'sm' ? 16 : 18} />
    </button>
  )
}
