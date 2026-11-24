import { For, Show } from 'solid-js'
import styles from './Choice.module.css'

export interface SliderProps {
  value: number
  min?: number
  max?: number
  step?: number
  /** 段階から選ぶときの値。小さい順に並べる。目盛りを付け、min・max・step の代わりに使う */
  steps?: readonly number[]
  /** 動かしているあいだ */
  onInput: (value: number) => void
  /** 動かし終えたとき */
  onChange?: (value: number) => void
  label: string
  class?: string
}

/** 値に最も近い段階の番号。 */
const nearestOf = (steps: readonly number[], v: number) =>
  steps.reduce((best, s, i) => (Math.abs(s - v) < Math.abs((steps[best] ?? 0) - v) ? i : best), 0)

export function Slider(props: SliderProps) {
  const min = () => (props.steps ? 0 : (props.min ?? 0))
  const max = () => (props.steps ? props.steps.length - 1 : (props.max ?? 100))
  const at = () => (props.steps ? nearestOf(props.steps, props.value) : props.value)
  const valueOf = (v: number) => (props.steps ? (props.steps[v] ?? props.value) : v)
  const pct = () => `${((at() - min()) / (max() - min())) * 100}%`
  const input = () => (
    <input
      type="range"
      class={[styles.slider, props.steps ? undefined : props.class]}
      style={{ '--p': pct() }}
      min={min()}
      max={max()}
      step={props.steps ? 1 : (props.step ?? 1)}
      value={at()}
      aria-label={props.label}
      aria-valuetext={props.steps ? `${at() + 1} / ${props.steps.length}` : undefined}
      data-tip={props.label}
      onInput={(e) => props.onInput(valueOf(e.currentTarget.valueAsNumber))}
      onChange={(e) => props.onChange?.(valueOf(e.currentTarget.valueAsNumber))}
    />
  )
  return (
    <Show when={props.steps} fallback={input()}>
      {(steps) => (
        <span class={[styles.stepped, props.class]}>
          <span class={styles.ticks} aria-hidden="true">
            <For each={steps()}>{(_, i) => <span class={styles.tick} data-on={i() <= at() || undefined} />}</For>
          </span>
          {input()}
        </span>
      )}
    </Show>
  )
}
