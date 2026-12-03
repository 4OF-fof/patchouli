import { Show, createSignal, onSettled } from 'solid-js'
import { Button, Kbd, TagPicker, type TagPickerProps, isTag, rove } from '@patchouli/ui'
import { enter, leave, onChange, useLeave } from '@patchouli/motion'
import { fold } from '../../model/search'
import { PlacePicker, type PlacePickerProps } from '../places/PlacePicker'
import styles from './SelectionBar.module.css'

export interface SelectionBarProps {
  count: number
  place: Pick<PlacePickerProps, 'current' | 'onPick'>
  tags: Pick<TagPickerProps, 'tags' | 'recent' | 'state' | 'onToggle'>
  /** ごみ箱に移せないときは渡さない */
  onDelete?: () => void
  onClear: () => void
}

/** 項目を選んでいるあいだ、page の下に出す操作。 */
export function SelectionBar(props: SelectionBarProps) {
  const [placing, setPlacing] = createSignal(false)
  const [tagging, setTagging] = createSignal(false)
  const leaving = useLeave(() => root)
  let root!: HTMLDivElement
  let placeButton!: HTMLButtonElement
  let tagButton!: HTMLButtonElement
  onSettled(() => enter(root, 'edge-bottom'))
  onChange(leaving, (on) => (on ? leave(root, 'edge-bottom') : enter(root, 'edge-bottom')))
  const onKeyDown = (e: KeyboardEvent) => {
    const all = [...root.querySelectorAll<HTMLButtonElement>(':scope > button')]
    const at = isTag(e.target, 'button') ? all.indexOf(e.target) : -1
    if (at >= 0) rove(e, all, { axis: 'x', wrap: true, edges: true, at })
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
      <Button
        ref={placeButton}
        size="sm"
        variant="quiet"
        aria-haspopup="dialog"
        aria-expanded={placing() ? 'true' : 'false'}
        icon="move"
        onClick={() => setPlacing(!placing())}
      >
        フォルダを変更
      </Button>
      <Button
        ref={tagButton}
        size="sm"
        variant="quiet"
        aria-haspopup="dialog"
        aria-expanded={tagging() ? 'true' : 'false'}
        icon="tag"
        onClick={() => setTagging(!tagging())}
      >
        タグを追加
      </Button>
      <Show when={props.onDelete}>
        {(del) => (
          <Button size="sm" variant="quiet" icon="trash" onClick={() => del()()}>
            ごみ箱に移動
          </Button>
        )}
      </Show>
      <span class={styles.sep} aria-hidden="true" />
      <Button size="sm" variant="quiet" icon="close" onClick={() => props.onClear()}>
        選択を解除
        <Kbd keys="Esc" />
      </Button>
      <PlacePicker
        {...props.place}
        open={placing()}
        onClose={() => setPlacing(false)}
        anchor={placeButton}
        side="top"
        align="center"
      />
      <TagPicker
        {...props.tags}
        open={tagging()}
        onClose={() => setTagging(false)}
        anchor={tagButton}
        side="top"
        align="center"
        fold={fold}
      />
    </div>
  )
}
