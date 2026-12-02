import { For, Show, createMemo, createSignal } from 'solid-js'
import { isHTMLElement } from '../dom'
import { Icon } from '../Icon/Icon'
import { Input } from '../Input/Input'
import { Popover } from '../Popover/Popover'
import type { Align, Side } from '../Popover/place'
import { Spinner } from '../Spinner/Spinner'
import styles from './TagPicker.module.css'

/** 選んだ項目のすべてに付いているか、一部にだけ付いているか */
export type TagState = 'on' | 'off' | 'mixed'

export interface TagPickerProps {
  open: boolean
  onClose: () => void
  anchor?: Element
  /** 右クリックした位置など、要素のない場所に出すとき */
  at?: { x: number; y: number }
  side?: Side
  align?: Align
  /** すべてのタグ。名前順に並べておく */
  tags: string[]
  /** 検索欄が空のときに先に出す */
  recent?: string[]
  /** AI が提案するタグ。まだないタグも含む。取得中は null で、省くと「おすすめ」の段を出さない */
  suggested?: string[] | null
  state: (tag: string) => TagState
  onToggle: (tag: string, on: boolean) => void
  /** 検索欄の文字とタグを比べる前に表記をそろえる。省くと小文字にするだけ */
  fold?: (s: string) => string
}

const CHECKED = { on: 'true', off: 'false', mixed: 'mixed' } as const

const lower = (s: string) => s.toLowerCase()

/** タグを付け外しするポップオーバー。欄に入力した名前のタグがなければ作成できる。 */
export function TagPicker(props: TagPickerProps) {
  const [query, setQuery] = createSignal('')
  let list!: HTMLDivElement
  const q = () => query().trim()
  const fold = (s: string) => (props.fold ?? lower)(s)
  const shown = createMemo(() => {
    const f = fold(q())
    if (f) return props.tags.filter((t) => fold(t).includes(f))
    const recent = (props.recent ?? []).filter((t) => props.tags.includes(t))
    return [...recent, ...props.tags.filter((t) => !recent.includes(t))]
  })
  const suggested = createMemo(() => {
    const s = props.suggested
    const f = fold(q())
    return s && f ? s.filter((t) => fold(t).includes(f)) : s
  })
  // 検索しているときは、当たる提案があるときだけ段を出す
  const suggesting = () => suggested() === null || (!!suggested() && (!q() || !!suggested()?.length))
  const creatable = () => !!q() && !props.tags.includes(q())
  const toggle = (tag: string) => props.onToggle(tag, props.state(tag) !== 'on')
  const create = () => {
    props.onToggle(q(), true)
    setQuery('')
  }
  const rows = () => [...list.querySelectorAll<HTMLElement>('button')]
  const move = (e: KeyboardEvent, input?: HTMLInputElement) => {
    const all = rows()
    const now = isHTMLElement(e.target) ? all.indexOf(e.target) : -1
    if (now < 0) return
    const next = e.key === 'ArrowDown' ? now + 1 : now - 1
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    if (next < 0) input?.focus()
    else all[Math.min(next, all.length - 1)]?.focus()
  }
  let input: HTMLInputElement | undefined
  const row = (tag: string) => (
    <button
      type="button"
      role="checkbox"
      aria-checked={CHECKED[props.state(tag)]}
      class={styles.row}
      onClick={() => toggle(tag)}
    >
      <span class={styles.box} aria-hidden="true">
        <Icon name={props.state(tag) === 'mixed' ? 'minus' : 'check'} size={12} />
      </span>
      <span class={styles.name}># {tag}</span>
      <Show when={!props.tags.includes(tag)}>
        <span class={styles.fresh}>新規</span>
      </Show>
    </button>
  )
  return (
    <Popover
      open={props.open}
      onClose={() => {
        setQuery('')
        props.onClose()
      }}
      anchor={props.anchor}
      at={props.at}
      side={props.side ?? 'bottom'}
      align={props.align ?? 'start'}
      class={styles.root}
      onOpen={() => input?.focus()}
      onKeyDown={(e) => move(e, input)}
    >
      <Input
        ref={(el) => (input = el)}
        icon="search"
        aria-label="タグ"
        placeholder="タグを検索または作成"
        value={query()}
        onInput={setQuery}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.isComposing && q()) {
            e.preventDefault()
            if (creatable()) create()
            else toggle(q())
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            rows()[0]?.focus()
          }
        }}
      />
      <div ref={list} class={styles.list}>
        <Show when={creatable()}>
          <button type="button" class={styles.row} onClick={create}>
            <Icon name="plus" size={14} class={styles.add} />
            <span class={styles.name}>「{q()}」を作成</span>
          </button>
        </Show>
        <Show when={suggesting()}>
          <p class={styles.group}>おすすめ</p>
          <Show when={suggested()} fallback={<Spinner class={styles.wait} />}>
            {(s) => (
              <For each={s()} fallback={<p class={styles.none}>候補はありません</p>}>
                {row}
              </For>
            )}
          </Show>
          <p class={styles.group}>すべて</p>
        </Show>
        <For
          each={shown()}
          fallback={
            <Show when={!creatable()}>
              <p class={styles.none}>一致するタグがありません</p>
            </Show>
          }
        >
          {row}
        </For>
      </div>
    </Popover>
  )
}
