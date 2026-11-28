import { For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Icon, type IconName } from '@patchouli/ui'
import styles from './Sidebar.module.css'

export interface SidebarEntry {
  id: string
  label: string
  icon: IconName
  count?: number
  current?: boolean
  onSelect: () => void
}

export interface SidebarProps {
  /** 上端の行に置くもの（サイドバーの開閉のボタン）。なければ行を出さない。 */
  head?: JSX.Element
  /** アイコンだけで並べるアプリ。名前はツールチップで出す。 */
  apps: SidebarEntry[]
  /** ピン留めした行き先。 */
  pinned: SidebarEntry[]
  /** この窓のタブの列。 */
  tabs?: JSX.Element
  /** 下端に置くもの。 */
  foot?: JSX.Element
  class?: string
}

function Entry(props: { entry: SidebarEntry }) {
  return (
    <button
      type="button"
      class={styles.entry}
      aria-current={props.entry.current ? 'page' : undefined}
      onClick={() => props.entry.onSelect()}
    >
      <Icon name={props.entry.icon} size={14} class={styles.icon} />
      <span class={styles.label}>{props.entry.label}</span>
      <Show when={props.entry.count !== undefined}>
        <span class={styles.count}>{props.entry.count}</span>
      </Show>
    </button>
  )
}

/** アプリのアイコンを 1 段に並べる上限。サイドバーの幅に入る数。 */
const APPS_PER_ROW = 4

/** 段の数を変えずに、各段の数がそろう列の数。5 個なら 3 列にして 3+2 にする。 */
const appColumns = (n: number) => Math.ceil(n / Math.max(1, Math.ceil(n / APPS_PER_ROW)))

/**
 * 窓の左のサイドバー。上からアプリのアイコン、ピン留めした行き先、この窓のタブを並べ、下端に foot を置く。
 * 上端の行は窓をつかんで動かす所を兼ねる。
 */
export function Sidebar(props: SidebarProps) {
  return (
    <nav class={[styles.root, props.class]} aria-label="サイドバー">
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
        <Show when={props.pinned.length > 0}>
          <div class={styles.list} role="group" aria-label="ピン留め">
            <For each={props.pinned} keyed={(p) => p.id}>
              {(p) => <Entry entry={p()} />}
            </For>
          </div>
        </Show>
        {props.tabs}
      </div>
      <Show when={props.foot}>
        <div class={styles.foot}>{props.foot}</div>
      </Show>
    </nav>
  )
}
