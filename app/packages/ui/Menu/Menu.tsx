import { For, Show, createMemo, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconRef } from '../Icon/Icon'
import { ariaBool } from '../aria'
import { isElement, isHTMLElement } from '../dom'
import { Kbd } from '../Kbd/Kbd'
import { Popover } from '../Popover/Popover'
import type { Align, Side } from '../Popover/place'
import { moveFocus } from '../rove'
import { useDelay } from '../delayed'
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

/** サブメニューの代わりに、検索欄のある一覧などを項目の横に開く */
export interface MenuPanel {
  label: string
  icon?: IconRef
  disabled?: boolean
  /** 開くたびに作り直す中身。選び終えたら done でメニューごと閉じる */
  panel: (done: () => void) => JSX.Element
}

export type MenuEntry = MenuAction | MenuGroup | MenuPanel | 'separator'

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

const focusIn = (panel: HTMLElement) => {
  if (!panel.contains(panel.ownerDocument.activeElement))
    panel.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true })
}

const mark = (entry: Pick<MenuAction, 'icon' | 'checked'>) => (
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
  /** 開いているパネルの欄に入力したか。入力したら、カーソルがほかの項目に触れても閉じない */
  let typed = false
  const closing = useDelay()

  const items = () =>
    [...el.querySelectorAll<HTMLElement>('[role^="menuitem"]')].filter(
      (i) => i.closest('[role="menu"]') === el && i.getAttribute('aria-disabled') !== 'true',
    )

  const move = (to: number | 'first' | 'last') => moveFocus(items(), to, { wrap: true })

  const openSub = (i: number | undefined, key: boolean) => {
    closing.cancel()
    byKey = key
    if (i !== sub()) typed = false
    setSub(i)
  }

  const onPointerEnter = (item: HTMLElement, i: number | undefined, disabled: boolean | undefined) => {
    if (typed && sub() !== undefined) return
    if (!disabled) {
      item.focus({ preventScroll: true })
      if (i !== undefined) return openSub(i, false)
    }
    if (sub() === undefined) return
    closing('--delay-hover-close', () => setSub(undefined))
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
        if (isElement(e.target) && e.target.closest('[popover]') !== el) closing.cancel()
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
          if ('items' in entry || 'panel' in entry) {
            let item!: HTMLButtonElement
            let layer!: HTMLDivElement
            const shown = createMemo(() => sub() === i())
            // 別のサブメニューを開くと、開いていたほうが閉じて onClose が来る。開いたほうまで閉じないよう、自分が開いているときだけ外す
            const close = () => setSub((s) => (s === i() ? undefined : s))
            // カーソルを合わせて開いたあとに項目を押しても、外側のクリックとして閉じないようにする
            const attach = (e: HTMLDivElement) => {
              layer = e
              item.popoverTargetElement = e
            }
            const panel = (p: MenuPanel) => {
              const times = createMemo((n: number = 0) => (shown() ? n + 1 : n))
              return (
                <Popover
                  ref={attach}
                  open={shown()}
                  onClose={close}
                  anchor={item}
                  side="right"
                  align="start"
                  gap={0}
                  inline
                  role="dialog"
                  aria-label={p.label}
                  onOpen={(e) => byKey && focusIn(e)}
                  onPointerEnter={(e) => focusIn(e.currentTarget)}
                  onInput={() => {
                    typed = true
                    closing.cancel()
                  }}
                >
                  <Show when={times()} keyed>
                    {p.panel(() => props.done())}
                  </Show>
                </Popover>
              )
            }
            return (
              <>
                <button
                  ref={item}
                  type="button"
                  role="menuitem"
                  tabindex="-1"
                  aria-haspopup={'panel' in entry ? 'dialog' : 'menu'}
                  aria-expanded={ariaBool(shown())}
                  aria-disabled={ariaBool(entry.disabled || undefined)}
                  data-sub={entry.disabled ? undefined : i()}
                  class={styles.item}
                  onClick={(e) => {
                    // popoverTargetElement の開閉をブラウザにさせない
                    e.preventDefault()
                    if (entry.disabled) return
                    if ('panel' in entry) {
                      if (shown()) focusIn(layer)
                      else openSub(i(), true)
                      return
                    }
                    if (!entry.onSelect) return openSub(i(), e.detail === 0)
                    props.done(entry)
                    entry.onSelect()
                  }}
                  onPointerEnter={(e) => onPointerEnter(e.currentTarget, i(), entry.disabled)}
                >
                  {mark(entry)}
                  <span class={styles.label}>{entry.label}</span>
                  <Icon name="chevron" class={styles.more} />
                </button>
                {'panel' in entry ? (
                  panel(entry)
                ) : (
                  <MenuList
                    ref={attach}
                    open={shown()}
                    onClose={close}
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
                )}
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
              onPointerEnter={(e) => onPointerEnter(e.currentTarget, undefined, entry.disabled)}
              onFocus={() => !entry.disabled && entry.onPreview?.(true)}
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
