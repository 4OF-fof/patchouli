import { For, Show } from 'solid-js'
import { Icon, type IconRef } from '@patchouli/ui'
import { type TabAction, TabMenu } from './TabMenu'
import { TabItem } from './TabItem'
import { animateTabs } from './motion'
import { type TabSlots, createTabRow, useSlots } from './row'
import styles from './TabStrip.module.css'

export interface TabEntry {
  id: number
  label: string
  icon: IconRef
  /** 同じワークスペースに並べているタブの数。 */
  count?: number
  /** 分割したワークスペースの、ペインごとに出しているタブ。左上のペインから順に並べる。 */
  panes?: TabEntry[]
  /** 並びの中での目印。出すタブが変わっても同じ行として動かすときに付ける。なければ id。 */
  key?: number
}

export interface TabStripProps {
  tabs: TabEntry[]
  current: number
  onSelect: (id: number) => void
  onClose: (id: number) => void
  onNew: () => void
  onAction?: (id: number, a: TabAction) => void
  /** 右クリックで出す項目。空なら出さない。 */
  actions?: (t: TabEntry) => TabAction[]
  /** id のタブを before の前に動かす。before がなければ末尾。 */
  onMove?: (id: number, before: number | undefined) => void
  /** id のタブを列の外へ運んでいるあいだ。位置は画面の上の位置で、列に戻ったら undefined。 */
  onDragAway?: (id: number, at: { x: number; y: number } | undefined) => void
  /** id のタブを列の外か窓の外で離したとき。位置は画面の上の位置。 */
  onDropAway?: (id: number, x: number, y: number) => void
  /** ほかの列から運んできたタブを受けられるようになったら、その受け口を渡す。なくなったら undefined。 */
  slots?: (s: TabSlots | undefined) => void
}

/** サイドバーに縦に並べるタブ。中クリックでも閉じる。 */
export function TabStrip(props: TabStripProps) {
  let list!: HTMLDivElement
  const row = createTabRow(props, 'y', () => list)
  useSlots((s) => props.slots?.(s), row)
  animateTabs(
    () => list,
    () => props.tabs,
    'y',
  )
  return (
    <div class={styles.root}>
      <div
        ref={list}
        class={[styles.list, row.listClass]}
        role="tablist"
        aria-label="タブ"
        aria-orientation="vertical"
        data-dragging={row.dragging() !== undefined || undefined}
      >
        <For keyed={false} each={props.tabs}>
          {(t, i) => <TabItem tab={t} index={i} row={row} tabs={props} classes={styles} axis="y" tip={false} />}
        </For>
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
      <button
        type="button"
        class={styles.add}
        tabindex={-1}
        data-tip="新しいタブを開く（Ctrl T）"
        onClick={() => props.onNew()}
      >
        <Icon name="plus" size={14} />
        <span class={styles.label}>新しいタブを開く</span>
      </button>
    </div>
  )
}
