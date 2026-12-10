import { For } from 'solid-js'
import { rove } from '../rove'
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
    const radios = [...el.querySelectorAll<HTMLElement>('[role="radio"]')]
    const at = props.options.findIndex((o) => o.value === props.value)
    const to = rove(e, radios, { axis: 'both', wrap: true, at })
    const next = to && props.options[radios.indexOf(to)]
    if (next) props.onChange(next.value)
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
