import { For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconRef } from '@patchouli/ui'
import { type TabSlots, carrying, createSortRow, useSlots } from '../tabs/row'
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

export interface SidebarProps {
  /** 上端の行に置くもの（サイドバーの開閉のボタン）。なければ行を出さない。 */
  head?: JSX.Element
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
 * 上端の行は窓をつかんで動かす所を兼ねる。ピンはドラッグで並べ替え、欄の外へ運べる。運んできたタブも受ける
 */
export function Sidebar(props: SidebarProps) {
  let root: HTMLElement | undefined
  let list: HTMLDivElement | undefined
  const fixed = () => props.pinned.filter((p) => p.fixed)
  const movable = () => props.pinned.filter((p) => !p.fixed)
  const row = createSortRow({
    ids: () => movable().map((p) => p.id),
    axis: 'y',
    list: () => list,
    get onMove() {
      return props.onPinMove
    },
    get onDragAway() {
      return props.onPinDragAway
    },
    get onDropAway() {
      return props.onPinDropAway
    },
    bounded: true,
    // 運んできたタブを受けるのは、アプリの下の線からピンの欄の下の線まで（欄の上の余白を含む）の、サイドバーの幅いっぱい
    accepts: (x, y) => {
      if (!list || !root) return false
      const r = list.getBoundingClientRect()
      const w = root.getBoundingClientRect()
      return !!r.height && x >= w.left && x <= w.right && y >= r.top && y <= r.bottom
    },
  })
  useSlots((s) => props.pinSlots?.(s), row)
  return (
    <nav ref={root} class={[styles.root, props.class]} aria-label="サイドバー">
      <Show when={props.head}>
        <div class={styles.head} data-tauri-drag-region>
          {props.head}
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
      <div class={styles.scroll}>
        <div
          ref={list}
          class={[styles.list, row.listClass]}
          role="group"
          aria-label="ピン留め"
          hidden={!props.pinned.length && !carrying()}
          data-tab-drop
          data-dragging={row.dragging() !== undefined || undefined}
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
                class={[styles.entry, row.itemClass]}
                style={{ transform: row.shift(i) }}
                aria-current={p().current ? 'page' : undefined}
                data-faded={p().faded || undefined}
                data-tab
                data-dragged={row.dragging() === i || undefined}
                data-lifted={row.lifted() === i || undefined}
                data-drop={row.dropAt(i)}
                onPointerDown={(e) => row.startDrag(i, e)}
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
            <div class={[styles.slot, row.itemClass]} data-drop={row.receiving() ? 'before' : undefined} />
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
