import styles from './Choice.module.css'

export interface SliderProps {
  value: number
  min: number
  max: number
  step?: number
  /** 動かしているあいだ */
  onInput: (value: number) => void
  /** 動かし終えたとき */
  onChange?: (value: number) => void
  label: string
  class?: string
}

export function Slider(props: SliderProps) {
  const pct = () => `${((props.value - props.min) / (props.max - props.min)) * 100}%`
  return (
    <input
      type="range"
      class={[styles.slider, props.class]}
      style={{ '--p': pct() }}
      min={props.min}
      max={props.max}
      step={props.step ?? 1}
      value={props.value}
      aria-label={props.label}
      data-tip={props.label}
      onInput={(e) => props.onInput(e.currentTarget.valueAsNumber)}
      onChange={(e) => props.onChange?.(e.currentTarget.valueAsNumber)}
    />
  )
}
