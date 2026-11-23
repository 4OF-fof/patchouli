import type { JSX } from '@solidjs/web'
import { Icon } from '../../../ui/Icon/Icon'
import { FloatingPill } from '../../controls/FloatingPill/FloatingPill'
import styles from './TopBar.module.css'

export interface TopBarProps {
  class?: string
  children?: JSX.Element
  actions?: JSX.Element
  onMore?: (e: MouseEvent & { currentTarget: HTMLElement }) => void
}

export function TopBar(props: TopBarProps) {
  return (
    <div class={`${styles.root} ${props.class ?? ''}`}>
      {props.children}
      <span class={styles.sp} />
      {props.actions}
      <FloatingPill icon aria-label="その他" onClick={(e) => props.onMore?.(e)}>
        <Icon name="more" />
      </FloatingPill>
    </div>
  )
}
