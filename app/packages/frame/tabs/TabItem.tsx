import { For, Show, createEffect } from 'solid-js'
import { Icon } from '@patchouli/ui'
import type { TabEntry, TabStripProps } from './TabStrip'
import type { TabRow } from './row'

/** タブの列の、タブ 1 つ分。分割したワークスペースは、ペインごとのタブを 1 行に並べる。 */
export function TabItem(props: {
  tab: () => TabEntry
  index: number
  row: TabRow
  tabs: TabStripProps
  /** 置く側の見た目。タブの列ごとの CSS Modules（tab・seg・main・parts・part・label・close）を渡す */
  classes: Readonly<Record<string, string>>
  axis: 'x' | 'y'
  /** 名前をツールチップでも出すか。名前が切れやすい列で出す */
  tip?: boolean
}) {
  let el!: HTMLDivElement
  const c = () => props.classes
  const t = () => props.tab()
  const selected = () => t().id === props.tabs.current
  const folded = () => (t().count ?? 0) > 1
  createEffect(selected, (s) => {
    if (s) el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  // 中クリックでは、分割したワークスペースもまとめて閉じる
  const aux = {
    onMouseDown: (e: MouseEvent) => e.button === 1 && e.preventDefault(),
    onAuxClick: (e: MouseEvent) => e.button === 1 && props.tabs.onClose(t().id),
    onKeyDown: (e: KeyboardEvent & { currentTarget: HTMLElement }) => rove(props.axis, e),
  }
  return (
    <div
      ref={el}
      class={[c().tab, props.row.itemClass]}
      style={{ transform: props.row.shift(props.index) }}
      data-tab
      data-current={selected()}
      data-dragged={props.row.dragging() === props.index || undefined}
      data-lifted={props.row.lifted() === props.index || undefined}
      data-drop={props.row.dropAt(props.index)}
      onPointerDown={(e) => props.row.startDrag(props.index, e)}
    >
      <div class={c().seg} data-current={selected()} onContextMenu={(e) => props.row.openMenu(t(), e)}>
        <Show
          when={t().panes}
          fallback={
            <button
              type="button"
              role="tab"
              class={c().main}
              aria-selected={selected() ? 'true' : 'false'}
              tabindex={selected() ? 0 : -1}
              data-tip={props.tip === false ? undefined : t().label}
              onClick={() => props.tabs.onSelect(t().id)}
              {...aux}
            >
              <Icon name={t().icon} size={14} />
              <span class={c().label}>{t().label}</span>
            </button>
          }
        >
          {(panes) => (
            <span class={c().parts}>
              <For each={panes()}>
                {(p) => {
                  const on = () => p.id === props.tabs.current
                  return (
                    <button
                      type="button"
                      role="tab"
                      class={c().part}
                      aria-selected={on() ? 'true' : 'false'}
                      tabindex={on() ? 0 : -1}
                      data-tip={p.label}
                      onClick={() => props.tabs.onSelect(p.id)}
                      {...aux}
                    >
                      <Icon name={p.icon} size={14} />
                      <span class={c().label}>{p.label}</span>
                    </button>
                  )
                }}
              </For>
            </span>
          )}
        </Show>
        <button
          type="button"
          class={c().close}
          tabindex={selected() ? 0 : -1}
          aria-label={folded() ? `「${t().label}」など ${t().count} 件のタブを閉じる` : `「${t().label}」を閉じる`}
          onClick={() => props.tabs.onClose(t().id)}
        >
          <Icon name="close" size={14} />
        </button>
      </div>
    </div>
  )
}

/** タブの列の矢印キー。フォーカスを隣のタブへ動かす（選ぶのは Enter か Space）。 */
function rove(axis: 'x' | 'y', e: KeyboardEvent & { currentTarget: HTMLElement }) {
  const [prev, next] = axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
  const list = e.currentTarget.closest('[role="tablist"]')
  if (!list) return
  const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')]
  const at = tabs.indexOf(e.currentTarget)
  const to =
    e.key === prev ? at - 1 : e.key === next ? at + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -2
  if (to === -2) return
  e.preventDefault()
  tabs[(to + tabs.length) % tabs.length]?.focus()
}
