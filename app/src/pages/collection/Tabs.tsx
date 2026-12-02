import { For, Show, createEffect, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { enter } from '@patchouli/motion'
import { requestFrame, useResize } from '@patchouli/ui'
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
  /** タブで切り替わる中身。切り替えたら下からせり上げる */
  panel?: () => Element | undefined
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
  let root!: HTMLDivElement
  let mark!: HTMLSpanElement
  // 選んだタブに印を重ね、切り替えたら印を滑らせる。タブの位置はタブの並びと各タブの大きさで変わる
  const measure = () => {
    const t = root.querySelector<HTMLElement>('[role=tab][aria-selected=true]')
    mark.hidden = !t
    if (!t) return
    mark.style.translate = `${t.offsetLeft}px ${t.offsetTop}px`
    mark.style.width = `${t.offsetWidth}px`
    mark.style.height = `${t.offsetHeight}px`
    if (!('sliding' in mark.dataset)) requestFrame(root, () => (mark.dataset.sliding = ''))
  }
  const sized = useResize(measure, { sameFrame: true })
  createEffect(() => props.value, measure, { defer: true })
  let was: string | undefined
  createEffect(
    () => props.value,
    (v) => {
      if (was !== undefined && v !== was) enter(props.panel?.(), 'rise')
      was = v
    },
  )
  onSettled(() => sized.observe(root))
  return (
    <div
      ref={root}
      class={[styles.root, { [styles.pill]: props.look === 'pill' }, props.class]}
      role="tablist"
      aria-label={props.label}
      tabindex={-1}
      onKeyDown={move}
    >
      <span ref={mark} class={styles.mark} hidden aria-hidden="true" />
      <For each={props.tabs}>
        {(t) => {
          const on = () => props.value === t.key
          let tab!: HTMLButtonElement
          onSettled(() => {
            sized.observe(tab)
            return () => sized.unobserve(tab)
          })
          return (
            <button
              ref={tab}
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
