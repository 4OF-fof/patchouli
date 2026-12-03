import { For, Show, createMemo, createSignal } from 'solid-js'
import { fold } from '../../model/search'
import { Input, Popover } from '@patchouli/ui'
import styles from './NamePopover.module.css'

export interface NamePopoverProps {
  open: boolean
  onClose: () => void
  anchor?: Element
  label: string
  placeholder: string
  /** 選べるタグ */
  tags: string[]
  onPick: (name: string) => void
}

/** 名前で絞り込んで、候補からタグを選ぶポップオーバー。 */
export function NamePopover(props: NamePopoverProps) {
  const [query, setQuery] = createSignal('')
  const q = () => query().trim().replace(/^#\s*/, '')
  const shown = createMemo(() => {
    const f = fold(q())
    return f ? props.tags.filter((t) => fold(t).includes(f)) : props.tags
  })
  const pick = (name: string) => {
    setQuery('')
    props.onPick(name)
  }
  const enter = () => {
    const exact = props.tags.find((t) => t === q())
    const first = exact ?? shown()[0]
    if (first) pick(first)
  }
  return (
    <Popover
      open={props.open}
      onClose={() => {
        setQuery('')
        props.onClose()
      }}
      anchor={props.anchor}
      side="bottom"
      align="end"
      role="dialog"
      aria-label={props.label}
      class={styles.root}
      onOpen={(el) => el.querySelector('input')?.focus()}
    >
      <Input
        aria-label={props.label}
        placeholder={props.placeholder}
        value={query()}
        onInput={setQuery}
        onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && enter()}
      />
      <Show when={shown().length} fallback={<span class={styles.none}>一致するタグがありません</span>}>
        <div class={styles.options}>
          <For each={shown()}>
            {(t) => (
              <button type="button" class={styles.option} onClick={() => pick(t)}>
                # {t}
              </button>
            )}
          </For>
        </div>
      </Show>
    </Popover>
  )
}
