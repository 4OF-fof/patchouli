import { Show, createSignal } from 'solid-js'
import { Button } from '../../ui/Button/Button'
import { Kbd } from '../../ui/Kbd/Kbd'
import { useLeaving } from '../../ui/Presence/Presence'
import { TagPicker, type TagPickerProps } from '../../ui/TagPicker/TagPicker'
import styles from './SelectionBar.module.css'

export interface SelectionBarProps {
  count: number
  onMove: (anchor: HTMLElement) => void
  tags: Pick<TagPickerProps, 'tags' | 'recent' | 'state' | 'onToggle'>
  /** ごみ箱に移せないときは渡さない */
  onDelete?: () => void
  onClear: () => void
}

const MOVES: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 }

/** 項目を選んでいるあいだ、page の下に出す操作。 */
export function SelectionBar(props: SelectionBarProps) {
  const [tagging, setTagging] = createSignal(false)
  const leaving = useLeaving()
  let root!: HTMLDivElement
  let tagButton!: HTMLButtonElement
  // 矢印キーでボタンを移る
  const onKeyDown = (e: KeyboardEvent) => {
    const all = [...root.querySelectorAll<HTMLButtonElement>(':scope > button')]
    const now = e.target instanceof HTMLButtonElement ? all.indexOf(e.target) : -1
    if (now < 0) return
    const step = MOVES[e.key]
    const next = step ? now + step : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : undefined
    if (next === undefined) return
    e.preventDefault()
    all[(next + all.length) % all.length]?.focus()
  }
  return (
    <div
      ref={root}
      role="toolbar"
      tabindex={-1}
      aria-label="選択した項目の操作"
      class={styles.root}
      data-leaving={leaving() || undefined}
      onKeyDown={onKeyDown}
    >
      <span class={styles.count}>{props.count} 件を選択中</span>
      <span class={styles.sep} aria-hidden="true" />
      <Button size="sm" variant="quiet" aria-haspopup="menu" onClick={(e) => props.onMove(e.currentTarget)}>
        所属を変更
      </Button>
      <Button
        ref={tagButton}
        size="sm"
        variant="quiet"
        aria-haspopup="dialog"
        aria-expanded={tagging() ? 'true' : 'false'}
        onClick={() => setTagging(!tagging())}
      >
        タグを追加
      </Button>
      <Show when={props.onDelete}>
        {(del) => (
          <Button size="sm" variant="quiet" onClick={() => del()()}>
            ごみ箱に移動
          </Button>
        )}
      </Show>
      <span class={styles.sep} aria-hidden="true" />
      <Button size="sm" variant="quiet" onClick={() => props.onClear()}>
        選択を解除
        <Kbd keys="Esc" />
      </Button>
      <TagPicker
        {...props.tags}
        open={tagging()}
        onClose={() => setTagging(false)}
        anchor={tagButton}
        side="top"
        align="center"
      />
    </div>
  )
}
