import { For, Show, createMemo, createSignal, createUniqueId } from 'solid-js'
import { fold } from '../../model/search'
import { Icon } from '../../ui/Icon/Icon'
import { pct } from './format'
import styles from './TagAdd.module.css'

export interface TagAddProps {
  /** すべてのタグ */
  tags: string[]
  /** まだ付けていない提案の候補 */
  candidates: { tag: string; p: number | null }[]
  /** 付けると決めたタグ */
  chosen: string[]
  count: (tag: string) => number
  onAdd: (tag: string) => void
}

const MAX = 8

/** 入力した名前のタグを候補から選んで追加する欄。なければ新しいタグとして追加する。 */
export function TagAdd(props: TagAddProps) {
  const id = createUniqueId()
  const [query, setQuery] = createSignal('')
  const [active, setActive] = createSignal(0)
  const q = () => query().trim()
  const options = createMemo(() => {
    const f = fold(q())
    if (!f) return []
    const cands = props.candidates
      .filter((c) => fold(c.tag).includes(f))
      .map((c) => ({ tag: c.tag, note: c.p === null ? '新しいタグ' : `候補 ${pct(c.p)}%` }))
    const known = new Set([...props.chosen, ...cands.map((c) => c.tag)])
    const rest = props.tags
      .filter((t) => !known.has(t) && fold(t).includes(f))
      .slice(0, MAX)
      .map((t) => ({ tag: t, note: `${props.count(t)} 件` }))
    return [...cands, ...rest]
  })
  const creatable = () =>
    !!q() && !props.chosen.includes(q()) && !props.tags.includes(q()) && !options().some((o) => o.tag === q())
  const total = () => options().length + (creatable() ? 1 : 0)
  const open = () => total() > 0
  const optionId = (i: number) => `${id}-${i}`
  const add = (tag: string) => {
    props.onAdd(tag)
    setQuery('')
    setActive(0)
  }
  const choose = (i: number) => {
    const o = options()[i]
    if (o) add(o.tag)
    else if (creatable()) add(q())
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!open()) return
      e.preventDefault()
      const n = total()
      setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
    } else if (e.key === 'Enter') {
      if (!open()) return
      e.preventDefault()
      choose(Math.min(active(), total() - 1))
    } else if (e.key === 'Escape' && query()) {
      e.preventDefault()
      e.stopPropagation()
      setQuery('')
    }
  }
  const option = (i: number, label: () => string, note?: string, plus?: boolean) => (
    <button
      type="button"
      role="option"
      tabindex="-1"
      id={optionId(i)}
      aria-selected={i === active() ? 'true' : 'false'}
      class={styles.option}
      onPointerDown={(e) => e.preventDefault()}
      onPointerEnter={() => setActive(i)}
      onClick={() => choose(i)}
    >
      <Show when={plus}>
        <Icon name="plus" size={12} />
      </Show>
      <span class={styles.name}>{label()}</span>
      <Show when={note}>
        <span class={styles.note}>{note}</span>
      </Show>
    </button>
  )
  return (
    <div class={styles.root}>
      <input
        type="text"
        role="combobox"
        aria-label="タグを追加"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={id}
        aria-autocomplete="list"
        aria-activedescendant={open() ? optionId(Math.min(active(), total() - 1)) : undefined}
        placeholder="タグを追加"
        class={styles.input}
        value={query()}
        onInput={(e) => {
          setQuery(e.currentTarget.value)
          setActive(0)
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setQuery('')}
      />
      <Show when={open()}>
        <div id={id} role="listbox" aria-label="タグの候補" class={styles.list}>
          <For each={options()}>{(o, i) => option(i(), () => `# ${o.tag}`, o.note)}</For>
          <Show when={creatable()}>
            <Show when={options().length}>
              <div class={styles.sep} aria-hidden="true" />
            </Show>
            {option(options().length, () => `新しいタグ「${q()}」を作成`, undefined, true)}
          </Show>
        </div>
      </Show>
    </div>
  )
}
