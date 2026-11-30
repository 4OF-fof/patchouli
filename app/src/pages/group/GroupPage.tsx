import { For, Show, createMemo, createSignal } from 'solid-js'
import { useLibrary, useNav } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type Group, type Item, facesOf, thumbOf } from '../../model/library'
import { PageBar, PageSide } from '@patchouli/frame'
import { usePage } from '../../shell/page'
import { EmptyState, IconButton } from '@patchouli/ui'
import {
  FilterChips,
  FilterSide,
  FilterToggle,
  FolderSection,
  ItemSort,
  NoMatch,
  PinnedGrids,
  ViewTools,
  createCollection,
} from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import { LibraryTree } from '../collection/LibraryTree'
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
  const c = createCollection({ kind: 'group', items: all, facets: ['kind', 'tag', 'age', 'state'] })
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
  const meta = () => (c.narrowed() ? undefined : `${all().length} 件`)

  const open = (it: Item) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v)
  }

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
      <PageSide>
        <LibraryTree current={id()} />
      </PageSide>
      <div ref={scroll} class={styles.main}>
        <SelectArea class={styles.content} order={order}>
          <FilterChips c={c} shown={all().filter(c.match()).length} total={all().length} />
          <Show
            when={all().length || folders().length}
            fallback={<EmptyState class={styles.empty} icon="group" text="まだ項目がありません" />}
          >
            <Show when={folders().length || items().length} fallback={<NoMatch c={c} />}>
              <Show when={folders().length}>
                <FolderSection label="グループ" count={folders().length}>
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
                </FolderSection>
              </Show>
              <PinnedGrids
                c={c}
                pinned={[]}
                rest={items()}
                titled={folders().length > 0}
                scroll={() => scroll}
                onOpen={open}
              />
            </Show>
          </Show>
        </SelectArea>
      </div>
      <FilterSide c={c} />
    </div>
  )
}
