import { For, Show, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconRef } from '../Icon/Icon'
import { ariaBool } from '../aria'
import { isElement, isHTMLElement } from '../dom'
import { Kbd } from '../Kbd/Kbd'
import { Popover } from '../Popover/Popover'
import type { Align, Side } from '../Popover/place'
import { msOf } from '@patchouli/motion'
import styles from './Menu.module.css'

export interface MenuAction {
  label: string
  icon?: IconRef
  /** 「Ctrl Shift P」のように半角スペースで区切る */
  keys?: string
  danger?: boolean
  disabled?: boolean
  /** オンとオフを持つ項目のとき */
  checked?: boolean
  onSelect: () => void
  /** 項目にフォーカスしたときと外れたとき。選ぶ前に結果を見せる */
  onPreview?: (shown: boolean) => void
}

export interface MenuGroup {
  label: string
  icon?: IconRef
  disabled?: boolean
  items: MenuEntry[]
  /** あれば、この項目自体も選べる。サブメニューはカーソルを合わせるか → キーで開く */
  onSelect?: () => void
  checked?: boolean
}

export type MenuEntry = MenuAction | MenuGroup | 'separator'

export interface MenuProps {
  open: boolean
  /** 閉じたとき。項目を選んで閉じたときは、その項目を渡す。項目の onSelect はこのあとに呼ぶ */
  onClose: (chosen?: MenuAction | MenuGroup) => void
  label: string
  items: MenuEntry[]
  anchor?: Element
  at?: { x: number; y: number }
  side?: Side
  align?: Align
  /** 項目の前に置く、何の操作かを示す要約。選べる項目ではないので、支援技術には label で伝える */
  head?: JSX.Element
}

export function Menu(props: MenuProps) {
  let root!: HTMLDivElement
  let chosen: MenuAction | MenuGroup | undefined
  return (
    <MenuList
      {...props}
      ref={(e) => (root = e)}
      onClose={() => {
        const c = chosen
        chosen = undefined
        props.onClose(c)
      }}
      done={(entry) => {
        chosen = entry
        root.hidePopover()
      }}
    />
  )
}

interface MenuListProps extends MenuProps {
  ref?: (el: HTMLDivElement) => void
  /** いちばん外のメニューまで閉じる。項目を選んで閉じるときは、その項目を渡す */
  done: (entry?: MenuAction | MenuGroup) => void
  /** サブメニューを開いた親の項目 */
  parent?: HTMLElement
  /** 親の項目自体も選べるか */
  selectable?: boolean
  focusFirst?: () => boolean
}

const mark = (entry: MenuAction | MenuGroup) => (
  <Show
    when={entry.checked !== undefined}
    fallback={<Show when={entry.icon}>{(name) => <Icon name={name()} class={styles.icon} />}</Show>}
  >
    <span class={styles.check}>
      <Show when={entry.checked}>
        <Icon name="check" />
      </Show>
    </span>
  </Show>
)

function MenuList(props: MenuListProps) {
  let el!: HTMLDivElement
  const [sub, setSub] = createSignal<number>()
  let byKey = false
  let closing: ReturnType<typeof setTimeout> | undefined

  const items = () =>
    [...el.querySelectorAll<HTMLElement>('[role^="menuitem"]')].filter(
      (i) => i.closest('[role="menu"]') === el && i.getAttribute('aria-disabled') !== 'true',
    )

  const move = (to: number | 'first' | 'last') => {
    const list = items()
    if (!list.length) return
    const now = list.findIndex((i) => i === el.ownerDocument.activeElement)
    const next =
      to === 'first'
        ? 0
        : to === 'last'
          ? list.length - 1
          : now < 0
            ? to > 0
              ? 0
              : list.length - 1
            : (now + to + list.length) % list.length
    list[next].focus()
  }

  const openSub = (i: number | undefined, key: boolean) => {
    clearTimeout(closing)
    byKey = key
    setSub(i)
  }

  const onPointerEnter = (item: HTMLElement, i: number | undefined) => {
    item.focus({ preventScroll: true })
    if (i !== undefined) return openSub(i, false)
    if (sub() === undefined) return
    clearTimeout(closing)
    closing = setTimeout(() => setSub(undefined), msOf(el, '--delay-hover-close'))
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (!isHTMLElement(e.target) || e.target.closest('[role="menu"]') !== el) return
    switch (e.key) {
      case 'ArrowDown':
        move(1)
        break
      case 'ArrowUp':
        move(-1)
        break
      case 'Home':
        move('first')
        break
      case 'End':
        move('last')
        break
      case 'ArrowRight': {
        const i = e.target.dataset.sub
        if (i === undefined) return
        openSub(Number(i), true)
        break
      }
      case 'ArrowLeft':
        if (!props.parent) return
        props.onClose()
        props.parent.focus()
        break
      case 'Tab':
        props.done()
        break
      default:
        return
    }
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <Popover
      ref={(e) => {
        el = e
        props.ref?.(e)
      }}
      open={props.open}
      onClose={props.onClose}
      anchor={props.anchor}
      passAnchorClick={props.selectable}
      at={props.at}
      side={props.side}
      align={props.align}
      inline={!!props.parent}
      gap={props.parent ? 0 : undefined}
      onOpen={() => {
        if (!props.parent || props.focusFirst?.()) move('first')
      }}
      role="menu"
      aria-label={props.label}
      class={styles.menu}
      onKeyDown={onKeyDown}
      onPointerOver={(e) => {
        if (isElement(e.target) && e.target.closest('[role="menu"]') !== el) clearTimeout(closing)
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <Show when={!props.parent && props.head}>
        <div class={styles.head} aria-hidden="true">
          {props.head}
        </div>
        <hr class={styles.sep} />
      </Show>
      <For each={props.items}>
        {(entry, i) => {
          if (entry === 'separator') return <hr class={styles.sep} />
          if ('items' in entry) {
            let item!: HTMLButtonElement
            return (
              <>
                <button
                  ref={item}
                  type="button"
                  role="menuitem"
                  tabindex="-1"
                  aria-haspopup="menu"
                  aria-expanded={ariaBool(sub() === i())}
                  aria-disabled={ariaBool(entry.disabled || undefined)}
                  data-sub={i()}
                  class={styles.item}
                  onClick={(e) => {
                    if (entry.disabled) return
                    if (!entry.onSelect) return openSub(i(), e.detail === 0)
                    props.done(entry)
                    entry.onSelect()
                  }}
                  onPointerEnter={(e) => !entry.disabled && onPointerEnter(e.currentTarget, i())}
                >
                  {mark(entry)}
                  <span class={styles.label}>{entry.label}</span>
                  <Icon name="chevron" class={styles.more} />
                </button>
                <MenuList
                  open={sub() === i()}
                  // 別のサブメニューを開くと、開いていたほうが閉じて onClose が来る。開いたほうまで閉じないよう、自分が開いているときだけ外す
                  onClose={() => setSub((s) => (s === i() ? undefined : s))}
                  label={entry.label}
                  items={entry.items}
                  anchor={item}
                  side="right"
                  align="start"
                  done={props.done}
                  parent={item}
                  selectable={!!entry.onSelect}
                  focusFirst={() => byKey}
                />
              </>
            )
          }
          return (
            <button
              type="button"
              role={entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              tabindex="-1"
              aria-checked={ariaBool(entry.checked)}
              aria-disabled={ariaBool(entry.disabled || undefined)}
              class={[styles.item, { [styles.danger]: entry.danger }]}
              onClick={() => {
                if (entry.disabled) return
                props.done(entry)
                entry.onSelect()
              }}
              onPointerEnter={(e) => onPointerEnter(e.currentTarget, undefined)}
              onFocus={() => entry.onPreview?.(true)}
              onBlur={() => entry.onPreview?.(false)}
            >
              {mark(entry)}
              <span class={styles.label}>{entry.label}</span>
              <Show when={entry.keys}>{(keys) => <Kbd keys={keys()} />}</Show>
            </button>
          )
        }}
      </For>
    </Popover>
  )
}
