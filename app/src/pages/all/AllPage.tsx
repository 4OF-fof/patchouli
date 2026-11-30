import { For, Show, createMemo, createSignal } from 'solid-js'
import { useLibrary, useNav } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type Item, facesOf, thumbOf } from '../../model/library'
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
import { SaveSmartFolder } from '../collection/SaveSmartFolder'
import styles from '../collection/Collection.module.css'

/** すべての項目の一覧。フォルダ・ピン留めした項目・フォルダに入っていない項目の順に並べる。 */
export function AllPage() {
  const page = usePage()
  const { lib } = useLibrary()
  const nav = useNav()
  const c = createCollection({
    kind: 'all',
    items: () => lib().items,
    facets: ['kind', 'tag', 'project', 'age', 'state'],
  })
  const [flat, setFlat] = createSignal(false)

  let scroll!: HTMLDivElement

  // 絞り込んでいるときは、フォルダの中まで探す
  const deep = () => flat() || c.narrowed()
  const pinned = createMemo(() =>
    lib()
      .pins.flatMap((id) => lib().byId.get(id) ?? [])
      .filter(c.match()),
  )
  const rest = createMemo(() => {
    const pins = new Set(lib().pins)
    return c.arrange(lib().items.filter((it) => !pins.has(it.id) && (deep() || it.group === null)))
  })
  const folders = createMemo(() =>
    deep()
      ? []
      : lib()
          .groups.filter((g) => g.parent === null)
          .toSorted((a, b) => a.name.localeCompare(b.name, 'ja')),
  )
  const order = createMemo(() => [...pinned(), ...rest()].map((it) => it.id))
  const total = () => lib().items.length
  const meta = () => (c.narrowed() ? undefined : `${total()} 件`)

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
        <LibraryTree />
      </PageSide>
      <div ref={scroll} class={styles.main}>
        <SelectArea class={styles.content} order={order}>
          <FilterChips c={c} shown={lib().items.filter(c.match()).length} total={total()} />
          <Show when={total()} fallback={<EmptyState class={styles.empty} icon="grid" text="まだ項目がありません" />}>
            <Show when={pinned().length || folders().length || rest().length} fallback={<NoMatch c={c} />}>
              <Show when={folders().length}>
                <FolderSection label="グループ" count={folders().length}>
                  <For each={folders()}>
                    {(g) => (
                      <FolderCard
                        name={g.name}
                        count={lib().inGroup(g.id).length}
                        faces={facesOf(lib(), g.id).map((it) => thumbOf(it, 'S'))}
                        size={c.size()}
                        onOpen={() => page.open({ s: 'group', id: g.id })}
                      />
                    )}
                  </For>
                </FolderSection>
              </Show>
              <PinnedGrids
                c={c}
                pinned={pinned()}
                rest={rest()}
                titled={folders().length > 0}
                scroll={() => scroll}
                onOpen={open}
              />
            </Show>
          </Show>
        </SelectArea>
      </div>
      <FilterSide c={c} tools={<SaveSmartFolder c={c} />} />
    </div>
  )
}
