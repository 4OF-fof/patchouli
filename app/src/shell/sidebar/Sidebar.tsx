import { For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import type { Activity } from '../../app/background'
import { IconButton } from '../../ui/Button/IconButton'
import { Icon, type IconName } from '../../ui/Icon/Icon'
import { useOverlay } from '../overlay'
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
  library: string
  onLibrary?: () => void
  /** アイコンだけで並べる場所。名前はツールチップで出す。 */
  places: SidebarEntry[]
  /** ピン留めした場所。 */
  pinned: SidebarEntry[]
  /** この窓のタブの列。 */
  tabs: JSX.Element
  activities: Activity[]
  onSettings: () => void
  onPlugins: () => void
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

/**
 * 窓の左のサイドバー。上から場所のアイコン、ピン留めした場所、この窓のタブを並べる。
 * 上端の行は窓をつかんで動かす所を兼ねる。下端のライブラリ名から、ライブラリの切り替え・プラグイン・設定を開く。
 */
export function Sidebar(props: SidebarProps) {
  const overlay = useOverlay()
  const openMenu = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    overlay.menu({
      label: 'ライブラリ',
      anchor: e.currentTarget,
      items: [
        {
          label: 'ライブラリを切り替え',
          icon: 'library',
          disabled: !props.onLibrary,
          onSelect: () => props.onLibrary?.(),
        },
        'separator',
        { label: 'プラグイン', icon: 'plugin', onSelect: () => props.onPlugins() },
        { label: '設定', icon: 'settings', onSelect: () => props.onSettings() },
      ],
    })
  return (
    <nav class={[styles.root, props.class]} aria-label="サイドバー">
      <Show when={props.head}>
        <div class={styles.head} data-tauri-drag-region>
          {props.head}
        </div>
      </Show>
      <div class={styles.places}>
        <For each={props.places}>
          {(p) => (
            <button
              type="button"
              class={styles.place}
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
            <For each={props.pinned}>{(p) => <Entry entry={p} />}</For>
          </div>
        </Show>
        {props.tabs}
      </div>
      <div class={styles.foot}>
        <For each={props.activities}>
          {(a) => (
            <div class={styles.activity}>
              <span class={styles.dot} aria-hidden="true" />
              <span class={styles.label}>
                {a.label}
                <Show when={a.total}>{(total) => `（${a.done ?? 0} / ${total()}）`}</Show>
                <Show when={a.rate !== undefined}>{`（${Math.round((a.rate ?? 0) * 100)}%）`}</Show>
              </span>
              <Show when={a.onStop}>
                {(stop) => <IconButton icon="stop" size="sm" label="中止" onClick={() => stop()()} />}
              </Show>
            </div>
          )}
        </For>
        <button type="button" class={styles.library} aria-haspopup="menu" onClick={openMenu}>
          <Icon name="library" size={14} class={styles.icon} />
          <span class={styles.label}>{props.library}</span>
          <Icon name="more" size={14} class={styles.icon} />
        </button>
      </div>
    </nav>
  )
}
