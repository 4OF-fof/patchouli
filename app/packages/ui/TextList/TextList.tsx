import { For, Show, createEffect, createSignal } from 'solid-js'
import { Button } from '../Button/Button'
import { IconButton } from '../Button/IconButton'
import { CommitInput } from '../Input/Input'
import styles from './TextList.module.css'

export interface TextListProps {
  values: string[]
  onChange: (values: string[]) => void
  /** 1 行の名前。読み上げと削除のボタンに使う。 */
  name: string
  /** 足せないもの（空・重複のほか）。 */
  reject?: (value: string) => boolean
  class?: string
}

/** 文字を 1 行に 1 つずつ並べ、書き換え・追加・削除ができる一覧。Enter か離れたときに確定する。 */
export function TextList(props: TextListProps) {
  let root!: HTMLDivElement
  let adder: HTMLInputElement | undefined
  const [adding, setAdding] = createSignal(false)
  createEffect(
    () => adding(),
    (on) => {
      if (on) adder?.focus()
    },
  )
  const ok = (v: string, except?: number) =>
    !!v && !props.values.some((x, i) => x === v && i !== except) && !props.reject?.(v)

  const commit = (i: number, v: string) => {
    if (props.values[i] === undefined) return
    if (!v) props.onChange(props.values.filter((_, k) => k !== i))
    else if (ok(v, i)) props.onChange(props.values.map((x, k) => (k === i ? v : x)))
  }
  const add = (el: HTMLInputElement) => {
    const v = el.value.trim()
    el.value = ''
    if (ok(v)) props.onChange([...props.values, v])
  }
  const focusRow = (i: number) => root.querySelectorAll<HTMLInputElement>('input')[i]?.focus()
  const next = (i: number) => {
    if (i + 1 < props.values.length) focusRow(i + 1)
    else setAdding(true)
  }
  const onAddKey = (e: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
    if (e.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      add(e.currentTarget)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.value = ''
      setAdding(false)
    } else if (e.key === 'Backspace' && !e.currentTarget.value && props.values.length) {
      e.preventDefault()
      setAdding(false)
      focusRow(props.values.length - 1)
    }
  }

  return (
    <div ref={root} class={[styles.root, props.class]}>
      <For keyed={false} each={props.values}>
        {(v, i) => (
          <div class={styles.row}>
            <CommitInput
              class={styles.input}
              value={v()}
              aria-label={`${props.name} ${i + 1}`}
              onCommit={(x) => commit(i, x)}
              onEnter={() => next(i)}
            />
            <IconButton
              size="sm"
              icon="close"
              label={`${props.name}「${v()}」を削除`}
              onClick={() => props.onChange(props.values.filter((_, k) => k !== i))}
            />
          </div>
        )}
      </For>
      <Show
        when={adding()}
        fallback={
          <Button class={styles.add} variant="quiet" size="sm" icon="plus" onClick={() => setAdding(true)}>
            追加
          </Button>
        }
      >
        <div class={styles.row}>
          <input
            ref={adder}
            type="text"
            autocomplete="off"
            class={styles.input}
            placeholder={`${props.name}を入力`}
            aria-label={`${props.name}を追加`}
            onKeyDown={onAddKey}
            onBlur={(e) => {
              add(e.currentTarget)
              setAdding(false)
            }}
          />
        </div>
      </Show>
    </div>
  )
}
