import { Show, createUniqueId, omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconName } from '../Icon/Icon'
import styles from './Input.module.css'

interface FieldProps {
  /** 欄の上に出す名前。省くときは aria-label を付ける */
  label?: string
  /** 正しい値を「名前を入力してください」のように書く */
  error?: string
  class?: string
  id?: string
}

export interface InputProps
  extends FieldProps, Omit<JSX.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onInput' | 'class' | 'id'> {
  value: string
  onInput: (value: string) => void
  /** 検索と絞り込みの欄は search */
  icon?: IconName
}

export function Input(props: InputProps) {
  const id = createUniqueId()
  const rest = omit(props, 'label', 'error', 'class', 'value', 'onInput', 'icon', 'id')
  return (
    <Field id={props.id ?? id} label={props.label} error={props.error} class={props.class}>
      {(describedBy) => (
        <span class={[styles.box, { [styles.invalid]: !!props.error }]}>
          <Show when={props.icon}>{(name) => <Icon name={name()} size={14} class={styles.icon} />}</Show>
          <input
            autocomplete="off"
            {...rest}
            id={props.id ?? id}
            class={styles.input}
            value={props.value}
            aria-invalid={props.error ? 'true' : undefined}
            aria-describedby={describedBy()}
            onInput={(e) => props.onInput(e.currentTarget.value)}
          />
        </span>
      )}
    </Field>
  )
}

export interface TextAreaProps
  extends FieldProps, Omit<JSX.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onInput' | 'class' | 'id'> {
  value: string
  onInput: (value: string) => void
}

export function TextArea(props: TextAreaProps) {
  const id = createUniqueId()
  const rest = omit(props, 'label', 'error', 'class', 'value', 'onInput', 'id')
  return (
    <Field id={props.id ?? id} label={props.label} error={props.error} class={props.class}>
      {(describedBy) => (
        <textarea
          rows={6}
          {...rest}
          id={props.id ?? id}
          class={[styles.box, styles.area, { [styles.invalid]: !!props.error }]}
          value={props.value}
          aria-invalid={props.error ? 'true' : undefined}
          aria-describedby={describedBy()}
          onInput={(e) => props.onInput(e.currentTarget.value)}
        />
      )}
    </Field>
  )
}

function Field(props: FieldProps & { id: string; children: (describedBy: () => string | undefined) => JSX.Element }) {
  const errorId = () => `${props.id}-error`
  return (
    <span class={[styles.field, props.class]}>
      <Show when={props.label}>
        {(label) => (
          <label for={props.id} class={styles.label}>
            {label()}
          </label>
        )}
      </Show>
      {props.children(() => (props.error ? errorId() : undefined))}
      <Show when={props.error}>
        {(error) => (
          <span id={errorId()} class={styles.error}>
            {error()}
          </span>
        )}
      </Show>
    </span>
  )
}
