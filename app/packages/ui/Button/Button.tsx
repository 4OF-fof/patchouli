import { Show, omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconName } from '../Icon/Icon'
import { Spinner } from '../Spinner/Spinner'
import { useDelayed } from '../delayed'
import styles from './Button.module.css'

export interface ButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary は 1 つの領域に 1 つだけ置く */
  variant?: 'primary' | 'outline' | 'quiet' | 'danger'
  /** sm は帯の中に置く */
  size?: 'md' | 'sm'
  icon?: IconName
  /** 押した処理の最中。幅と色を変えずに押せなくし、--delay-busy を過ぎても続くときだけ文字の所にスピナーを重ねる */
  busy?: boolean
}

export function Button(props: ButtonProps) {
  const rest = omit(props, 'variant', 'size', 'icon', 'busy', 'class', 'children', 'type', 'onClick')
  const late = useDelayed(() => !!props.busy, '--delay-busy')
  const click: JSX.EventHandler<HTMLButtonElement, MouseEvent> = (e) => {
    if (props.busy) {
      e.preventDefault()
      return
    }
    const h = props.onClick
    if (typeof h === 'function') h(e)
    else h?.[0](h[1], e)
  }
  return (
    <button
      type={props.type ?? 'button'}
      {...rest}
      aria-busy={props.busy ? 'true' : undefined}
      onClick={click}
      class={[
        styles.root,
        styles[props.variant ?? 'outline'],
        { [styles.sm]: props.size === 'sm', [styles.waiting]: late() },
        props.class,
      ]}
    >
      <span class={styles.label}>
        <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
        {props.children}
      </span>
      <Show when={late()}>
        <Spinner class={styles.spin} />
      </Show>
    </button>
  )
}
