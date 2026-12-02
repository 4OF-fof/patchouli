import { For, Show } from 'solid-js'
import { Icon } from '@patchouli/ui'
import { TabMenu } from './TabMenu'
import type { TabStripProps } from './TabStrip'
import { TabItem } from './TabItem'
import { animateTabs } from './motion'
import { createTabRow } from './row'
import styles from './PaneHead.module.css'

/** ペインのタブ。 */
export function PaneHead(props: TabStripProps) {
  let list!: HTMLDivElement
  const row = createTabRow(props, 'x', () => list)
  animateTabs(
    () => list,
    () => props.tabs,
    () => props.current,
    'x',
  )
  return (
    <div class={styles.root} data-tauri-drag-region>
      <div class={styles.bar} data-tauri-drag-region>
        <div
          ref={list}
          class={[styles.list, row.listClass]}
          role="tablist"
          aria-label="ペインのタブ"
          data-dragging={row.dragging() !== undefined || undefined}
        >
          <For keyed={false} each={props.tabs}>
            {(t, i) => <TabItem tab={t} index={i} row={row} tabs={props} classes={styles} axis="x" />}
          </For>
        </div>
        <button
          type="button"
          class={styles.add}
          aria-label="このペインで新しいタブを開く"
          onClick={() => props.onNew()}
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
      <Show when={row.menu()} keyed>
        {(m) => (
          <TabMenu
            x={m.x}
            y={m.y}
            actions={m.actions}
            onAction={(a) => props.onAction?.(m.id, a)}
            onClose={() => row.setMenu(undefined)}
          />
        )}
      </Show>
    </div>
  )
}
