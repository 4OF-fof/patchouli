import { onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, Kbd, isTag, rove } from '@patchouli/ui'
import { enter, leave, onChange, useLeave } from '@patchouli/motion'
import styles from './SelectionBar.module.css'

export interface SelectionBarProps {
  count: number
  onClear: () => void
  /** 選んだものにかける操作のボタン。ボタンは帯の直下に置く */
  children: JSX.Element
}

/** 項目を選んでいるあいだ、page の下に出す操作。 */
export function SelectionBar(props: SelectionBarProps) {
  const leaving = useLeave(() => root)
  let root!: HTMLDivElement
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
      {props.children}
      <span class={styles.sep} aria-hidden="true" />
      <Button size="sm" variant="quiet" icon="close" onClick={() => props.onClear()}>
        選択を解除
        <Kbd keys="Esc" />
      </Button>
    </div>
  )
}
