import { For, Show, createMemo, createSignal } from 'solid-js'
import { useLibrary, useNav } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type Group, type Item, facesOf, thumbOf } from '../../model/library'
import { useActions } from '../../shell/actions'
import { PageBar } from '../../shell/band/PageBar'
import { usePage } from '../../shell/page'
import { IconButton } from '../../ui/Button/IconButton'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import {
  FilterChips,
  FilterSide,
  FilterToggle,
  ItemSort,
  ItemGrid,
  NoMatch,
  ViewTools,
  createCollection,
  focusedIn,
} from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import { InfoPopover } from '../collection/InfoPopover'
import { createInfo } from '../collection/info'
import type { GroupView } from '.'
import styles from '../collection/Collection.module.css'

/** グループ。中の項目とサブフォルダのカードを並べる。 */
export function GroupPage(props: { view: GroupView }) {
  const { lib } = useLibrary()
  const g = () => lib().groupBy.get(props.view.id)
  return <Show when={g()}>{(gr) => <Body group={gr()} />}</Show>
}

function Body(props: { group: Group }) {
  const page = usePage()
  const { lib } = useLibrary()
  const nav = useNav()
  const id = () => props.group.id
  const all = () => lib().inGroup(id())
  const c = createCollection({ kind: 'group', items: all, facets: ['kinds', 'tags', 'ages'] })
  const [flat, setFlat] = createSignal(false)

  let scroll!: HTMLDivElement

  const here = () => ({ project: props.group.project, group: id() })
  // 絞り込んでいるときは、フォルダの中まで探す
  const deep = () => flat() || c.narrowed()
  const items = createMemo(() => c.arrange(deep() ? all() : lib().inPlace(here())))
  const folders = createMemo(() =>
    deep()
      ? []
      : lib()
          .groupsIn(here())
          .toSorted((a, b) => a.name.localeCompare(b.name, 'ja')),
  )
  const order = createMemo(() => items().map((it) => it.id))
  const meta = () => `${c.narrowed() ? `${all().filter(c.match()).length} / ${all().length}` : all().length} 件`

  const open = (it: Item) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v)
  }
  const info = createInfo()
  useActions(() => [{ id: 'info', label: '情報を表示 / 非表示', keys: 'I', run: () => info.toggle(focusedIn(scroll)) }])

  return (
    <div class={styles.root}>
      <PageBar meta={meta()}>
        <ViewTools c={c} />
        <IconButton
          icon="subfolders"
          label="サブフォルダの項目も表示"
          pressed={flat()}
          onClick={() => setFlat(!flat())}
        />
        <ItemSort c={c} />
        <FilterToggle c={c} />
      </PageBar>
      <div ref={scroll} class={styles.main}>
        <SelectArea class={styles.content} order={order}>
          <FilterChips c={c} />
          <Show
            when={all().length || folders().length}
            fallback={<EmptyState class={styles.empty} icon="group" text="まだ項目がありません" />}
          >
            <Show when={folders().length || items().length} fallback={<NoMatch c={c} />}>
              <Show when={folders().length}>
                <section class={styles.folders} aria-label="フォルダ">
                  <For each={folders()}>
                    {(f) => (
                      <FolderCard
                        name={f.name}
                        count={lib().inGroup(f.id).length}
                        faces={facesOf(lib(), f.id).map((it) => thumbOf(it, 'S'))}
                        size={c.size()}
                        onOpen={() => page.open({ s: 'group', id: f.id })}
                      />
                    )}
                  </For>
                </section>
              </Show>
              <Show when={items().length}>
                <ItemGrid c={c} items={items()} scroll={() => scroll} info={info} onOpen={open} />
              </Show>
            </Show>
          </Show>
        </SelectArea>
      </div>
      <FilterSide c={c} />
      <InfoPopover info={info} scope={() => scroll} onOpen={open} />
    </div>
  )
}
