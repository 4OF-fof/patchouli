import { For, Show } from 'solid-js'
import type { Heading } from '../../model/library'
import styles from './Toc.module.css'

export interface TocProps {
  headings: Heading[]
  /** 表示している範囲の見出しの番号。最初の見出しより上なら -1 */
  current: number
  onSelect: (index: number) => void
}

/** 右端に見出しを短い線で並べ、カーソルを合わせるかフォーカスしたら見出しの一覧を出す。 */
export function Toc(props: TocProps) {
  return (
    <Show when={props.headings.length}>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- フォーカスしたときに一覧を開き、中の見出しへ Tab で移れるようにする */}
      <nav class={styles.root} aria-label="目次" tabindex={0}>
        <div class={styles.lines} aria-hidden="true">
          <For each={props.headings}>
            {(h, i) => (
              <span
                class={styles.line}
                data-level={Math.min(h.level, 3)}
                data-current={i() === props.current || undefined}
              />
            )}
          </For>
        </div>
        <ol class={styles.list}>
          <For each={props.headings}>
            {(h, i) => (
              <li>
                <button
                  type="button"
                  class={styles.item}
                  style={{ '--level': h.level - 1 }}
                  aria-current={i() === props.current ? 'location' : undefined}
                  onClick={(e) => {
                    props.onSelect(i())
                    e.currentTarget.blur()
                  }}
                >
                  {h.text}
                </button>
              </li>
            )}
          </For>
        </ol>
      </nav>
    </Show>
  )
}
