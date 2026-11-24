import { For, Show, createSignal } from 'solid-js'
import { Button } from '../../ui/Button/Button'
import { Icon } from '../../ui/Icon/Icon'
import { Input } from '../../ui/Input/Input'
import { type CollectionFilter, type Facet, type FacetKey, NO_FILTER, filtering } from './filter'
import styles from './FilterColumn.module.css'

export interface FilterColumnProps {
  filter: CollectionFilter
  onFilter: (f: CollectionFilter) => void
  facets: Facet[]
}

/** 段ごとに最初に出す候補の数 */
const LIMIT = 6

/** 一覧の右に開く絞り込みの列。 */
export function FilterColumn(props: FilterColumnProps) {
  const [expanded, setExpanded] = createSignal<ReadonlySet<FacetKey>>(new Set())
  const values = (key: FacetKey): readonly string[] => props.filter[key]
  const toggle = (key: FacetKey, value: string) => {
    const now = values(key)
    props.onFilter({ ...props.filter, [key]: now.includes(value) ? now.filter((v) => v !== value) : [...now, value] })
  }
  const expand = (key: FacetKey) => setExpanded((s) => new Set([...s, key]))
  return (
    <aside class={styles.root} aria-label="絞り込み">
      <Input
        icon="search"
        aria-label="名前で絞り込み"
        placeholder="名前で絞り込み"
        value={props.filter.name}
        onInput={(name) => props.onFilter({ ...props.filter, name })}
      />
      <For each={props.facets.filter((f) => f.options.length > 0)}>
        {(f) => {
          const shown = () => (expanded().has(f.key) ? f.options : f.options.slice(0, LIMIT))
          return (
            <section class={styles.facet}>
              <h2 class={styles.heading}>{f.label}</h2>
              <For each={shown()}>
                {(o) => (
                  <label class={styles.option} data-none={o.count === 0 || undefined}>
                    <input
                      type="checkbox"
                      class={styles.input}
                      checked={values(f.key).includes(o.value)}
                      onChange={() => toggle(f.key, o.value)}
                    />
                    <span class={styles.box} aria-hidden="true">
                      <Icon name="check" size={10} />
                    </span>
                    <span class={styles.name}>{o.label}</span>
                    <span class={styles.count}>{o.count}</span>
                  </label>
                )}
              </For>
              <Show when={!expanded().has(f.key) && f.options.length > LIMIT}>
                <button type="button" class={styles.more} onClick={() => expand(f.key)}>
                  すべて表示（{f.options.length}）
                </button>
              </Show>
            </section>
          )
        }}
      </For>
      <Show when={filtering(props.filter)}>
        <Button variant="quiet" size="sm" class={styles.clear} onClick={() => props.onFilter(NO_FILTER)}>
          絞り込みを解除
        </Button>
      </Show>
    </aside>
  )
}
