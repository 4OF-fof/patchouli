import { For, Show } from 'solid-js'
import type { Activity } from '../../app/background'
import { IconButton } from '../../ui/Button/IconButton'
import { Icon, type IconName } from '../../ui/Icon/Icon'
import styles from './Sidebar.module.css'

export interface SidebarEntry {
  id: string
  label: string
  icon: IconName
  count?: number
  current?: boolean
}

export interface SidebarProps {
  /** 固定したときは左のペイン、そうでなければ page の上に重ねる */
  pinned: boolean
  library: string
  onLibrary?: () => void
  places: SidebarEntry[]
  projects: SidebarEntry[]
  tags: SidebarEntry[]
  activities: Activity[]
  onPlace: (id: string) => void
  onProject: (name: string) => void
  onCreateProject?: () => void
  onTag: (tag: string) => void
  onAllTags: () => void
  onSettings: () => void
  onPlugins: () => void
  onPin: () => void
  onClose?: () => void
  ref?: (el: HTMLElement) => void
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

/** 場所・プロジェクト・タグに移るサイドバー。 */
export function Sidebar(props: SidebarProps) {
  return (
    <nav ref={props.ref} class={[styles.root, props.class]} aria-label="サイドバー" tabindex={-1}>
      <div class={styles.head}>
        <button type="button" class={styles.library} disabled={!props.onLibrary} onClick={() => props.onLibrary?.()}>
          {props.library}
        </button>
        <IconButton
          icon="pin"
          size="sm"
          label={props.pinned ? 'サイドバーの固定を解除' : 'サイドバーを固定'}
          pressed={props.pinned}
          onClick={() => props.onPin()}
        />
        <Show when={props.onClose}>
          {(close) => (
            <IconButton icon="close" size="sm" label="サイドバーを閉じる" keys="Esc" onClick={() => close()()} />
          )}
        </Show>
      </div>
      <div class={styles.scroll}>
        <div class={styles.list}>
          <For each={props.places}>{(p) => <Entry entry={p} onSelect={() => props.onPlace(p.id)} />}</For>
        </div>
        <div class={styles.section}>
          <span class={styles.heading}>プロジェクト</span>
          <Show when={props.onCreateProject}>
            {(create) => <IconButton icon="plus" size="sm" label="プロジェクトを作成" onClick={() => create()()} />}
          </Show>
        </div>
        <div class={styles.list}>
          <For each={props.projects}>{(p) => <Entry entry={p} onSelect={() => props.onProject(p.id)} />}</For>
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
        <button type="button" class={styles.entry} onClick={() => props.onSettings()}>
          <Icon name="settings" size={14} class={styles.icon} />
          <span class={styles.label}>設定</span>
        </button>
        <button type="button" class={styles.entry} onClick={() => props.onPlugins()}>
          <Icon name="plugin" size={14} class={styles.icon} />
          <span class={styles.label}>プラグイン</span>
        </button>
      </div>
    </nav>
  )
}
