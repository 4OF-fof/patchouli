import { For, createSignal, createUniqueId } from 'solid-js'
import { Icon } from '../Icon/Icon'
import { Popover } from '../Popover/Popover'
import type { ChoiceOption } from './Segmented'
import styles from './Choice.module.css'

export interface SelectProps<T extends string> {
  /** 5 個以上か、名前が長いとき。既定の値の名前には「（既定）」を添える */
  options: ChoiceOption<T>[]
  value: T
  onChange: (value: T) => void
  label: string
  disabled?: boolean
  class?: string
}

export function Select<T extends string>(props: SelectProps<T>) {
  const id = createUniqueId()
  let button!: HTMLButtonElement
  let list!: HTMLDivElement
  const [open, setOpen] = createSignal(false)
  const current = () => props.options.find((o) => o.value === props.value)

  const options = () => [...list.querySelectorAll<HTMLElement>('[role="option"]')]
  const move = (to: number | 'first' | 'last') => {
    const all = options()
    const now = all.findIndex((o) => o === list.ownerDocument.activeElement)
    const next = to === 'first' ? 0 : to === 'last' ? all.length - 1 : Math.max(0, Math.min(now + to, all.length - 1))
    all[next]?.focus()
  }
  const choose = (value: T) => {
    list.hidePopover()
    props.onChange(value)
  }
  const onListKey = (e: KeyboardEvent) => {
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(1),
      ArrowUp: () => move(-1),
      Home: () => move('first'),
      End: () => move('last'),
      Tab: () => list.hidePopover(),
    }
    const run = keys[e.key]
    if (!run) return
    e.preventDefault()
    run()
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={id}
        aria-label={props.label}
        disabled={props.disabled}
        class={[styles.select, props.class]}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          setOpen(true)
        }}
      >
        <span class={styles.value}>{current()?.label}</span>
        <Icon name="chevronDown" size={12} class={styles.chevron} />
      </button>
      <Popover
        ref={(e) => (list = e)}
        id={id}
        role="listbox"
        aria-label={props.label}
        open={open()}
        onClose={() => setOpen(false)}
        anchor={button}
        class={styles.list}
        onOpen={(el) => {
          el.style.minWidth = `${button.offsetWidth}px`
          const all = options()
          ;(all.find((o) => o.getAttribute('aria-selected') === 'true') ?? all[0])?.focus()
        }}
        onKeyDown={onListKey}
      >
        <For each={props.options}>
          {(o) => (
            <button
              type="button"
              role="option"
              tabindex="-1"
              aria-selected={o.value === props.value ? 'true' : 'false'}
              class={styles.option}
              onClick={() => choose(o.value)}
              onPointerEnter={(e) => e.currentTarget.focus({ preventScroll: true })}
            >
              <span class={styles.check}>
                <Icon name="check" />
              </span>
              <span class={styles.value}>{o.label}</span>
            </button>
          )}
        </For>
      </Popover>
    </>
  )
}
