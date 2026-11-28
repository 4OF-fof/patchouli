import styles from './Choice.module.css'

export interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  disabled?: boolean
  class?: string
}

export function Switch(props: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked ? 'true' : 'false'}
      aria-label={props.label}
      disabled={props.disabled}
      class={[styles.switch, props.class]}
      onClick={() => props.onChange(!props.checked)}
    >
      <span class={styles.knob} />
    </button>
  )
}
