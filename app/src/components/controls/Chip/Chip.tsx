import { Show, omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon } from '../../../ui/Icon/Icon'
import styles from './Chip.module.css'

export interface ChipProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  dashed?: boolean
  size?: 'lg'
  removeLabel?: string
  onRemove?: () => void
}

export function Chip(props: ChipProps) {
  const rest = omit(props, 'dashed', 'size', 'class', 'children', 'removeLabel', 'onRemove')
  return (
    <Show
      when={props.onRemove}
      fallback={
        <button
          type="button"
          class={[styles.root, props.class]}
          data-dashed={props.dashed}
          data-size={props.size}
          {...rest}
        >
          {props.children}
        </button>
      }
    >
      {(remove) => (
        <span class={[styles.root, styles.split, props.class]} data-size={props.size}>
          <button type="button" class={styles.main} {...rest}>
            {props.children}
          </button>
          <button
            type="button"
            class={styles.remove}
            aria-label={props.removeLabel}
            data-tip={props.removeLabel}
            onClick={() => remove()()}
          >
            <Icon name="close" size={12} />
          </button>
        </span>
      )}
    </Show>
  )
}
