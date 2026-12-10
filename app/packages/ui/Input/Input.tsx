import { Show, createUniqueId, omit } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconName } from '../Icon/Icon'
import { COMMIT_KEYS, type CommitOptions, useCommit } from './commit'
import styles from './Input.module.css'

export type { CommitOptions } from './commit'

interface FieldProps {
  /** 欄の上に出す名前。省くときは aria-label を付ける */
  label?: string
  /** 正しい値を「名前を入力してください」のように書く */
  error?: string
  class?: string
  id?: string
}

/** 打つたびに value を書き換える欄 */
interface Typed {
  value: string
  onInput: (value: string) => void
}

/** 欄が受け持つので、確定型の欄には渡せないもの */
type Owned = 'onInput' | 'onKeyDown' | 'onBlur'

/** 確定型の欄。打っているあいだは value で書き換えず、確定したときに onCommit を呼ぶ */
type Committed = CommitOptions & { [K in Owned]?: never }

type InputAttrs = Omit<JSX.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onInput' | 'class' | 'id'>
type AreaAttrs = Omit<JSX.TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onInput' | 'class' | 'id'>

const callRef = (ref: unknown, el: Element) => {
  if (typeof ref === 'function') ref(el)
}

export type CommitInputProps = CommitOptions &
  Omit<JSX.InputHTMLAttributes<HTMLInputElement>, keyof CommitOptions | Owned>

/** 枠のない確定型の 1 行の欄。見出しや一覧の行のように、置く所の見た目で書き換えたい値に使う。 */
export function CommitInput(props: CommitInputProps) {
  const c = useCommit(props, false)
  const rest = omit(props, ...COMMIT_KEYS, 'ref')
  return (
    <input
      type="text"
      autocomplete="off"
      {...rest}
      ref={(el) => {
        c.ref(el)
        callRef(props.ref, el)
      }}
      onInput={c.onInput}
      onKeyDown={c.onKeyDown}
      onBlur={c.onBlur}
    />
  )
}

export type CommitTextAreaProps = CommitOptions &
  Omit<JSX.TextareaHTMLAttributes<HTMLTextAreaElement>, keyof CommitOptions | Owned>

/** 枠のない確定型の複数行の欄。Enter は改行にし、離れたときと idle で確定する。 */
export function CommitTextArea(props: CommitTextAreaProps) {
  const c = useCommit(props, true)
  const rest = omit(props, ...COMMIT_KEYS, 'ref')
  return (
    <textarea
      {...rest}
      ref={(el) => {
        c.ref(el)
        callRef(props.ref, el)
      }}
      onInput={c.onInput}
      onKeyDown={c.onKeyDown}
      onBlur={c.onBlur}
    />
  )
}

export type InputProps = FieldProps & {
  /** 検索と絞り込みの欄は search */
  icon?: IconName
} & ((InputAttrs & Typed) | (Omit<InputAttrs, keyof Committed> & Committed))

export function Input(props: InputProps) {
  const id = createUniqueId()
  const rest = omit(props, 'label', 'error', 'class', 'icon', 'id')
  return (
    <Field id={props.id ?? id} label={props.label} error={props.error} class={props.class}>
      {(describedBy) => {
        const shared = () => ({
          id: props.id ?? id,
          class: styles.input,
          'aria-invalid': props.error ? ('true' as const) : undefined,
          'aria-describedby': describedBy(),
        })
        return (
          <span class={[styles.box, { [styles.invalid]: !!props.error }]}>
            <Show when={props.icon}>{(name) => <Icon name={name()} size={14} class={styles.icon} />}</Show>
            {'onCommit' in rest ? (
              <CommitInput {...rest} {...shared()} />
            ) : (
              <input
                autocomplete="off"
                {...omit(rest, 'value', 'onInput')}
                {...shared()}
                value={rest.value}
                onInput={(e) => rest.onInput(e.currentTarget.value)}
              />
            )}
          </span>
        )
      }}
    </Field>
  )
}

export type TextAreaProps = FieldProps & ((AreaAttrs & Typed) | (Omit<AreaAttrs, keyof Committed> & Committed))

export function TextArea(props: TextAreaProps) {
  const id = createUniqueId()
  const rest = omit(props, 'label', 'error', 'class', 'id')
  return (
    <Field id={props.id ?? id} label={props.label} error={props.error} class={props.class}>
      {(describedBy) => {
        const shared = () => ({
          rows: 6,
          id: props.id ?? id,
          class: [styles.box, styles.area, { [styles.invalid]: !!props.error }],
          'aria-invalid': props.error ? ('true' as const) : undefined,
          'aria-describedby': describedBy(),
        })
        return 'onCommit' in rest ? (
          <CommitTextArea {...shared()} {...rest} />
        ) : (
          <textarea
            {...shared()}
            {...omit(rest, 'value', 'onInput')}
            value={rest.value}
            onInput={(e) => rest.onInput(e.currentTarget.value)}
          />
        )
      }}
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
