import { For, Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import styles from './Tabs.module.css'

export interface TabItem {
  key: string
  label: string
  count?: number
}

export interface TabsProps {
  class?: string
  /** pill は見出しの下に線を引かず、選んだタブを面で示す（プラグインの種類など） */
  look?: 'line' | 'pill'
  label: string
  tabs: TabItem[]
  value: string
  onChange: (key: string) => void
  /** タブの後ろに置くもの（「グループを追加」など） */
  children?: JSX.Element
}

// タブの並びの中は ← → で移り、移った先を選ぶ
const move = (e: KeyboardEvent & { currentTarget: HTMLElement }) => {
  const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
  if (!by) return
  const tabs = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')]
  const i = tabs.findIndex((t) => t === e.target)
  const next = tabs[(i + by + tabs.length) % tabs.length]
  if (i < 0 || !next) return
  e.preventDefault()
  next.focus()
  next.click()
}

/** 見出しの下で項目を切り替えるタブ。件数を添える。 */
export function Tabs(props: TabsProps) {
  return (
    <div
      class={[styles.root, { [styles.pill]: props.look === 'pill' }, props.class]}
      role="tablist"
      aria-label={props.label}
      tabindex={-1}
      onKeyDown={move}
    >
      <For each={props.tabs}>
        {(t) => {
          const on = () => props.value === t.key
          return (
            <button
              type="button"
              role="tab"
              class={styles.tab}
              aria-selected={on() ? 'true' : 'false'}
              tabindex={on() ? 0 : -1}
              onClick={() => props.onChange(t.key)}
            >
              {t.label}
              <Show when={t.count !== undefined}>
                <span class={styles.count}>{t.count}</span>
              </Show>
            </button>
          )
        }}
      </For>
      {props.children}
    </div>
  )
}
