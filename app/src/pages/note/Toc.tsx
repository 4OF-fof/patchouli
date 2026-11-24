import { For, Show } from 'solid-js'
import type { Heading } from '../../model/library'
import styles from './Toc.module.css'

export interface TocProps {
  headings: Heading[]
  /** 表示している範囲の見出しの番号。最初の見出しより上なら -1 */
  current: number
  onSelect: (index: number) => void
}

/** 右端に見出しを短い線で並べる。カーソルを合わせるかフォーカスした線は伸ばし、横に見出しの札を出す。 */
export function Toc(props: TocProps) {
  return (
    <Show when={props.headings.length}>
      <nav class={styles.root} aria-label="目次">
        <ol class={styles.list}>
          <For each={props.headings}>
            {(h, i) => (
              <li
                class={styles.row}
                data-level={Math.min(h.level, 3)}
                data-current={i() === props.current || undefined}
              >
                <button
                  type="button"
                  class={styles.item}
                  aria-current={i() === props.current ? 'location' : undefined}
                  onClick={(e) => {
                    props.onSelect(i())
                    e.currentTarget.blur()
                  }}
                >
                  <span class={styles.label}>{h.text}</span>
                  <span class={styles.bar} aria-hidden="true" />
                </button>
              </li>
            )}
          </For>
        </ol>
      </nav>
    </Show>
  )
}
