import { For, Show } from 'solid-js'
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
}

export interface SidebarProps {
  library: string
  onLibrary?: () => void
  places: SidebarEntry[]
  projects: SidebarEntry[]
  tags: SidebarEntry[]
  activities: Activity[]
  onPlace: (id: string) => void
  onProject: (name: string) => void
  onAllProjects: () => void
  onCreateProject?: () => void
  onTag: (tag: string) => void
  onAllTags: () => void
  onSettings: () => void
  onPlugins: () => void
  class?: string
}

function Entry(props: { entry: SidebarEntry; onSelect: () => void }) {
  return (
    <button
      type="button"
      class={styles.entry}
      aria-current={props.entry.current ? 'page' : undefined}
      onClick={() => props.onSelect()}
    >
      <Icon name={props.entry.icon} size={14} class={styles.icon} />
      <span class={styles.label}>{props.entry.label}</span>
      <Show when={props.entry.count !== undefined}>
        <span class={styles.count}>{props.entry.count}</span>
      </Show>
    </button>
  )
}

/** 場所・プロジェクト・タグに移るサイドバー。下端のライブラリ名から、ライブラリの切り替え・プラグイン・設定を開く。 */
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
      <div class={styles.scroll}>
        <div class={styles.list}>
          <For each={props.places}>{(p) => <Entry entry={p} onSelect={() => props.onPlace(p.id)} />}</For>
        </div>
        <div class={styles.section}>
          <span class={styles.heading}>プロジェクト</span>
          <button type="button" class={styles.more} onClick={() => props.onAllProjects()}>
            すべて表示
          </button>
        </div>
        <div class={styles.list}>
          <For each={props.projects}>{(p) => <Entry entry={p} onSelect={() => props.onProject(p.id)} />}</For>
          <Show when={props.onCreateProject}>
            {(create) => (
              <button type="button" class={[styles.entry, styles.add]} onClick={() => create()()}>
                <Icon name="plus" size={14} class={styles.icon} />
                <span class={styles.label}>プロジェクトを作成</span>
              </button>
            )}
          </Show>
        </div>
        <div class={styles.section}>
          <span class={styles.heading}>タグ</span>
          <button type="button" class={styles.more} onClick={() => props.onAllTags()}>
            すべて表示
          </button>
        </div>
        <div class={styles.list}>
          <For each={props.tags}>{(t) => <Entry entry={t} onSelect={() => props.onTag(t.id)} />}</For>
        </div>
      </div>
      <div class={styles.foot}>
        <For each={props.activities}>
          {(a) => (
            <div class={styles.activity}>
              <span class={styles.dot} aria-hidden="true" />
              <span class={styles.label}>
                {a.label}
                <Show when={a.total}>{(total) => `（${a.done ?? 0} / ${total()}）`}</Show>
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
