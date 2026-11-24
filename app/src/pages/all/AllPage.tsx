import { For, Show, createMemo, createSignal } from 'solid-js'
import { useLibrary, useNav } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type Item, facesOf, thumbOf } from '../../model/library'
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
  NoMatch,
  PinnedGrids,
  ViewTools,
  createCollection,
  focusedIn,
} from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import { InfoPopover } from '../collection/InfoPopover'
import { createInfo } from '../collection/info'
import styles from '../collection/Collection.module.css'

/** すべての項目の一覧。フォルダ・ピン留めした項目・フォルダに入っていない項目の順に並べる。 */
export function AllPage() {
  const page = usePage()
  const { lib } = useLibrary()
  const nav = useNav()
  const c = createCollection({ kind: 'all', items: () => lib().items, facets: ['kinds', 'tags', 'projects', 'ages'] })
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
  const meta = () => `${c.narrowed() ? `${lib().items.filter(c.match()).length} / ${total()}` : total()} 件`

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
          <Show when={total()} fallback={<EmptyState class={styles.empty} icon="grid" text="まだ項目がありません" />}>
            <Show when={pinned().length || folders().length || rest().length} fallback={<NoMatch c={c} />}>
              <Show when={folders().length}>
                <section class={styles.folders} aria-label="フォルダ">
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
                </section>
              </Show>
              <PinnedGrids c={c} pinned={pinned()} rest={rest()} scroll={() => scroll} info={info} onOpen={open} />
            </Show>
          </Show>
        </SelectArea>
      </div>
      <FilterSide c={c} />
      <InfoPopover info={info} scope={() => scroll} onOpen={open} />
    </div>
  )
}
