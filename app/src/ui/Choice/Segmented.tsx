import { For } from 'solid-js'
import styles from './Choice.module.css'

export interface ChoiceOption<T extends string> {
  value: T
  label: string
}

export interface SegmentedProps<T extends string> {
  /** 2〜4 個。それより多いときは Select */
  options: ChoiceOption<T>[]
  value: T
  onChange: (value: T) => void
  label: string
  class?: string
}

export function Segmented<T extends string>(props: SegmentedProps<T>) {
  let el!: HTMLDivElement
  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const list = props.options
    const now = list.findIndex((o) => o.value === props.value)
    const next = (now + step + list.length) % list.length
    props.onChange(list[next].value)
    el.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
  }
  return (
    <div
      ref={el}
      role="radiogroup"
      tabindex="-1"
      aria-label={props.label}
      class={[styles.segmented, props.class]}
      onKeyDown={onKeyDown}
    >
      <For each={props.options}>
        {(o) => (
          <button
            type="button"
            role="radio"
            aria-checked={o.value === props.value ? 'true' : 'false'}
            tabindex={o.value === props.value ? 0 : -1}
            class={styles.segment}
            onClick={() => props.onChange(o.value)}
          >
            {o.label}
          </button>
        )}
      </For>
    </div>
  )
}
