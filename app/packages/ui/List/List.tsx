import type { JSX } from '@solidjs/web'
import { ariaBool } from '../aria'
import { isNode } from '../dom'
import styles from './List.module.css'

export interface ListProps {
  label: string
  /** 複数の行を選べる一覧のとき */
  multiple?: boolean
  class?: string
  children: JSX.Element
}

const focusRow = (row: HTMLElement | undefined) => {
  row?.focus({ preventScroll: true })
  row?.scrollIntoView({ block: 'nearest' })
}

/** ↑ ↓ で行を移る一覧。Tab では一覧に 1 回だけ止まり、選択中の行か先頭の行にフォーカスする。 */
export function List(props: ListProps) {
  let el!: HTMLDivElement
  const rows = () =>
    [...el.querySelectorAll<HTMLElement>('[role="option"]')].filter((r) => r.closest('[role="listbox"]') === el)
  const onKeyDown = (e: KeyboardEvent) => {
    const all = rows()
    const now = all.findIndex((r) => r === el.ownerDocument.activeElement)
    const to = { ArrowDown: now + 1, ArrowUp: now - 1, Home: 0, End: all.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    focusRow(all[Math.max(0, Math.min(to, all.length - 1))])
  }
  return (
    <div
      ref={el}
      role="listbox"
      aria-label={props.label}
      aria-multiselectable={props.multiple ? 'true' : undefined}
      tabindex="0"
      class={[styles.list, props.class]}
      onKeyDown={onKeyDown}
      onFocus={(e) => {
        if (e.target !== el) return
        const all = rows()
        focusRow(all.find((r) => r.getAttribute('aria-selected') === 'true') ?? all[0])
      }}
      onFocusIn={(e) => {
        if (e.target !== el) el.tabIndex = -1
      }}
      onFocusOut={(e) => {
        if (!(isNode(e.relatedTarget) && el.contains(e.relatedTarget))) el.tabIndex = 0
      }}
    >
      {props.children}
    </div>
  )
}

/** 一覧の上に置く列の見出し。一覧の行と同じ部品で列をそろえる。 */
export function ListHead(props: { class?: string; children: JSX.Element }) {
  return (
    <div class={[styles.row, styles.head, props.class]} aria-hidden="true">
      {props.children}
    </div>
  )
}

export interface ListRowProps {
  selected?: boolean
  /** クリックと Space。Ctrl や Shift との組み合わせは event で見る */
  onSelect?: (e: MouseEvent | KeyboardEvent) => void
  /** ダブルクリックと Enter */
  onOpen?: () => void
  class?: string
  children: JSX.Element
}

export function ListRow(props: ListRowProps) {
  return (
    <div
      role="option"
      tabindex="-1"
      aria-selected={ariaBool(!!props.selected)}
      class={[styles.row, props.class]}
      onClick={(e) => props.onSelect?.(e)}
      onDblClick={() => props.onOpen?.()}
      onKeyDown={(e) => {
        if (e.key === 'Enter') props.onOpen?.()
        else if (e.key === ' ') props.onSelect?.(e)
        else return
        e.preventDefault()
      }}
    >
      {props.children}
    </div>
  )
}

/** 行の先頭の 28px のサムネイル。画像のない項目は種類のアイコンを入れる */
export function ListThumb(props: { children: JSX.Element }) {
  return <span class={styles.thumb}>{props.children}</span>
}

export function ListName(props: { children: JSX.Element }) {
  return <span class={styles.name}>{props.children}</span>
}

/** メタ情報の列。width をそろえて列にする */
export function ListCell(props: { width?: number; align?: 'start' | 'end'; children?: JSX.Element }) {
  return (
    <span
      class={[styles.cell, { [styles.end]: props.align === 'end' }]}
      style={props.width ? { width: `${props.width}px` } : undefined}
    >
      {props.children}
    </span>
  )
}
