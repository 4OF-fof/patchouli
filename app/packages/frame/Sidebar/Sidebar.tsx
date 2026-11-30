import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, IconButton, type IconRef } from '@patchouli/ui'
import { type Drag, type TabSlots, carrying, dragTab, shiftOf } from '../tabs/row'
import styles from './Sidebar.module.css'

export interface SidebarEntry {
  id: string
  label: string
  icon: IconRef
  count?: number
  current?: boolean
  /** ピンの欄で、つかめない行。先頭に並べ、ほかのピンはこの後ろに入る。 */
  fixed?: boolean
  /** 行き先を開いても中身を出せない。薄く出す */
  faded?: boolean
  onSelect: () => void
}

/** サイドバーの真ん中に出すもの。tabs はピンとタブ、page は今の画面が描いたもの。 */
export type SidebarView = 'tabs' | 'page'

export interface SidebarProps {
  /** 上端の行に置くもの（サイドバーの開閉のボタン）。head も onView もなければ行を出さない。 */
  head?: JSX.Element
  view?: SidebarView
  /** 上端の行に、真ん中に出すものの切り替えを置く。 */
  onView?: (v: SidebarView) => void
  /** 今の画面が描いたものの入れ物。なければ「画面ごとの表示」は選べず、ピンとタブを出す。 */
  page?: HTMLElement
  /** アイコンだけで並べるアプリ。名前はツールチップで出す。 */
  apps: SidebarEntry[]
  /** ピン留めした行き先。 */
  pinned: SidebarEntry[]
  /** id のピンを before の前に動かす。before がなければ末尾。なければピンはつかめない。 */
  onPinMove?: (id: string, before: string | undefined) => void
  /** id のピンを欄の外へ運んでいるあいだ。位置は画面の上の位置で、欄に戻ったら undefined。 */
  onPinDragAway?: (id: string, at: { x: number; y: number } | undefined) => void
  /** id のピンを欄の外か窓の外で離したとき。位置は画面の上の位置。 */
  onPinDropAway?: (id: string, x: number, y: number) => void
  /** つかめるピンを右クリックしたとき。 */
  onPinMenu?: (id: string, e: MouseEvent) => void
  /** 運んできたタブをピンの欄で受けられるようになったら、その受け口を渡す。番号はつかめるピンの中での位置。 */
  pinSlots?: (s: TabSlots | undefined) => void
  /** この窓のタブの列。 */
  tabs?: JSX.Element
  /** 下端に置くもの。 */
  foot?: JSX.Element
  class?: string
}

/** アプリのアイコンを 1 段に並べる上限。サイドバーの幅に入る数。 */
const APPS_PER_ROW = 4

/** 段の数を変えずに、各段の数がそろう列の数。5 個なら 3 列にして 3+2 にする。 */
const appColumns = (n: number) => Math.ceil(n / Math.max(1, Math.ceil(n / APPS_PER_ROW)))

const PIN = ':scope > [data-tab]'

const entry = (p: SidebarEntry) => (
  <>
    <Icon name={p.icon} size={14} class={styles.icon} />
    <span class={styles.label}>{p.label}</span>
    <Show when={p.count !== undefined}>
      <span class={styles.count}>{p.count}</span>
    </Show>
  </>
)

/**
 * 窓の左のサイドバー。上からアプリのアイコン、ピン、この窓のタブを並べ、下端に foot を置く。
 * 「画面ごとの表示」では、ピンとタブの代わりに今の画面が描いたものを出す。
 * 上端の行は窓をつかんで動かす所を兼ねる。ピンはドラッグで並べ替え、欄の外へ運べる。運んできたタブも受ける
 */
export function Sidebar(props: SidebarProps) {
  let root: HTMLElement | undefined
  let list: HTMLDivElement | undefined
  let holder: HTMLDivElement | undefined
  const showPage = () => props.view === 'page' && !!props.page
  // 入れ物はタブごとに 1 つで、固定したサイドバーと重ねたサイドバーのどちらにも動くので、自分の所にあるときだけ外す
  createEffect(
    () => props.page,
    (el) => {
      if (!el || !holder) return undefined
      const at = holder
      at.replaceChildren(el)
      return () => {
        if (el.parentNode === at) el.remove()
      }
    },
  )
  const fixed = () => props.pinned.filter((p) => p.fixed)
  const movable = () => props.pinned.filter((p) => !p.fixed)
  const [drag, setDrag] = createSignal<Drag>()
  const [incoming, setIncoming] = createSignal<number>()
  const startDrag = (i: number, e: PointerEvent) => {
    const id = movable()[i]?.id
    if (id === undefined || !list || !props.onPinMove) return
    dragTab(e, i, list, 'y', {
      onDrag: setDrag,
      onDrop: (d) => {
        if (d.to === d.from) return
        const others = movable().filter((_, j) => j !== d.from)
        props.onPinMove?.(id, others[d.to]?.id)
      },
      onAway: props.onPinDragAway && ((at) => props.onPinDragAway?.(id, at)),
      onDropAway: props.onPinDropAway && ((x, y) => props.onPinDropAway?.(id, x, y)),
      bounded: true,
    })
  }
  const shift = (i: number) => {
    const d = drag()
    const by = d && shiftOf(d, i)
    return by ? `translateY(${by}px)` : undefined
  }
  /** 運んできたタブが入る印。i 番目のつかめるピンの前（last なら後ろ）。 */
  const dropAt = (i: number) => {
    const n = incoming()
    if (n === i) return 'before'
    return n === movable().length && i === movable().length - 1 ? 'after' : undefined
  }
  /** 運んできたタブを受けるのは、アプリの下の線からピンの欄の下の線まで（欄の上の余白を含む）の、サイドバーの幅いっぱい。 */
  const slots: TabSlots = {
    slotAt: (x, y) => {
      if (!list || !root) return undefined
      const r = list.getBoundingClientRect()
      const w = root.getBoundingClientRect()
      if (!r.height || x < w.left || x > w.right || y < r.top || y > r.bottom) return undefined
      return [...list.querySelectorAll(PIN)].filter((el) => {
        const b = el.getBoundingClientRect()
        return y > (b.top + b.bottom) / 2
      }).length
    },
    mark: setIncoming,
  }
  onSettled(() => {
    props.pinSlots?.(slots)
  })
  onCleanup(() => props.pinSlots?.(undefined))
  return (
    <nav ref={root} class={[styles.root, props.class]} aria-label="サイドバー">
      <Show when={props.head || props.onView}>
        <div class={styles.head} data-tauri-drag-region={props.head !== undefined || undefined}>
          {props.head}
          <Show when={props.onView}>
            {(onView) => (
              <div class={styles.views} role="group" aria-label="サイドバーの表示">
                <IconButton
                  size="sm"
                  icon="list"
                  label="タブの一覧"
                  pressed={!showPage()}
                  onClick={() => onView()('tabs')}
                />
                <IconButton
                  size="sm"
                  icon="tree"
                  label="画面ごとの表示"
                  pressed={showPage()}
                  disabled={!props.page}
                  onClick={() => onView()('page')}
                />
              </div>
            )}
          </Show>
        </div>
      </Show>
      <div class={styles.apps} style={{ '--cols': appColumns(props.apps.length) }}>
        <For each={props.apps}>
          {(p) => (
            <button
              type="button"
              class={styles.app}
              aria-label={p.label}
              aria-current={p.current ? 'page' : undefined}
              data-tip={p.label}
              onClick={() => p.onSelect()}
            >
              <Icon name={p.icon} />
            </button>
          )}
        </For>
      </div>
      <div class={styles.page} ref={holder} hidden={!showPage()} />
      <div class={styles.scroll} hidden={showPage()}>
        <div
          ref={list}
          class={styles.list}
          role="group"
          aria-label="ピン留め"
          hidden={!props.pinned.length && !carrying()}
          data-tab-drop
          data-dragging={drag() !== undefined || undefined}
        >
          <For each={fixed()} keyed={(p) => p.id}>
            {(p) => (
              <button
                type="button"
                class={styles.entry}
                aria-current={p().current ? 'page' : undefined}
                onClick={() => p().onSelect()}
              >
                {entry(p())}
              </button>
            )}
          </For>
          <For each={movable()} keyed={false}>
            {(p, i) => (
              <button
                type="button"
                class={styles.entry}
                style={{ transform: shift(i) }}
                aria-current={p().current ? 'page' : undefined}
                data-faded={p().faded || undefined}
                data-tab
                data-dragged={drag()?.from === i || undefined}
                data-lifted={(drag()?.lifted && drag()?.from === i) || undefined}
                data-drop={dropAt(i)}
                onPointerDown={(e) => startDrag(i, e)}
                onClick={() => p().onSelect()}
                onContextMenu={(e) => {
                  if (!props.onPinMenu) return
                  e.preventDefault()
                  props.onPinMenu(p().id, e)
                }}
              >
                {entry(p())}
              </button>
            )}
          </For>
          <Show when={!movable().length && carrying()}>
            <div class={styles.slot} data-drop={incoming() !== undefined ? 'before' : undefined} />
          </Show>
        </div>
        {props.tabs}
      </div>
      <Show when={props.foot}>
        <div class={styles.foot}>{props.foot}</div>
      </Show>
    </nav>
  )
}
