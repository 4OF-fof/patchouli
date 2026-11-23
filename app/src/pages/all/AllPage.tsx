import { For, Show, createMemo, createSignal } from 'solid-js'
import { useLibrary, useNav } from '../../app/services'
import { useHoverPreview } from '../../components/media/HoverPreview/HoverPreview'
import { JustifiedList } from '../../components/media/JustifiedRow/JustifiedList'
import { SelectArea } from '../../components/media/Selection/Selection'
import { sorter } from '../../model/filter'
import { type Item, NOTE_LABEL, facesOf, thumbOf } from '../../model/library'
import { type CardSize, type Sort, cardSizeOf, prefs, setCardSize } from '../../model/prefs'
import { useFormats } from '../../plugins/formats'
import { useActions } from '../../shell/actions'
import { PageBar } from '../../shell/band/PageBar'
import { usePage } from '../../shell/page'
import { Button } from '../../ui/Button/Button'
import { IconButton } from '../../ui/Button/IconButton'
import { Chip } from '../../ui/Chip/Chip'
import { Segmented } from '../../ui/Choice/Segmented'
import { Select } from '../../ui/Choice/Select'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { FilterColumn } from '../collection/FilterColumn'
import { FolderCard } from '../collection/FolderCard'
import { InfoPopover } from '../collection/InfoPopover'
import { Tile } from '../collection/Tile'
import {
  type CollectionFilter,
  type FacetKey,
  NO_FILTER,
  chipLabel,
  facetsOf,
  filtering,
  matcher,
} from '../collection/filter'
import { createInfo } from '../collection/info'
import styles from '../collection/Collection.module.css'

/** 段の高さ（px） */
const HEIGHTS: Record<CardSize, number> = { S: 100, M: 140, L: 200 }

const SORTS: { value: Sort; label: string }[] = [
  { value: 'moved', label: '更新順' },
  { value: 'name', label: '名前順' },
  { value: 'kind', label: '種類順' },
]

const SIZES: { value: CardSize; label: string }[] = [
  { value: 'S', label: 'S' },
  { value: 'M', label: 'M' },
  { value: 'L', label: 'L' },
]

const FACETS: FacetKey[] = ['kinds', 'tags', 'projects', 'ages']

const size = () => cardSizeOf('all')

const CHIP_KIND = { kinds: 'state', tags: 'tag', projects: 'project', ages: 'state' } as const

/** すべての項目の一覧。フォルダに入っていない項目とフォルダを並べ、ピン留めした項目は先頭の段に分ける。 */
export function AllPage() {
  const page = usePage()
  const { lib } = useLibrary()
  const nav = useNav()
  const formats = useFormats()
  const preview = useHoverPreview()
  const kindOf = (it: Item) => (it.note ? NOTE_LABEL : (formats().get(it.ext)?.name ?? 'その他'))
  const [sort, setSort] = createSignal<Sort>(prefs().sort)
  const [filter, setFilter] = createSignal<CollectionFilter>(NO_FILTER)
  const [flat, setFlat] = createSignal(false)
  const [filterOpen, setFilterOpen] = createSignal(false)

  let scroll!: HTMLDivElement

  const narrowed = () => filtering(filter())
  const match = createMemo(() => matcher(filter(), kindOf))
  // 絞り込んでいるときは、フォルダの中まで探す
  const deep = () => flat() || narrowed()
  const pinned = createMemo(() =>
    lib()
      .pins.flatMap((id) => lib().byId.get(id) ?? [])
      .filter(match()),
  )
  const rest = createMemo(() => {
    const pins = new Set(lib().pins)
    return lib()
      .items.filter((it) => !pins.has(it.id) && (deep() || it.group === null) && match()(it))
      .toSorted(sorter(sort(), kindOf))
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
  const meta = () => `${narrowed() ? `${lib().items.filter(match()).length} / ${total()}` : total()} 件`
  const facets = createMemo(() => facetsOf(lib().items, kindOf))

  const values = (key: FacetKey): readonly string[] => filter()[key]
  const chips = createMemo(() => {
    const f = filter()
    const name = f.name.trim()
    return [
      ...(name
        ? [{ id: 'name', kind: 'state' as const, label: `名前：${name}`, remove: () => setFilter({ ...f, name: '' }) }]
        : []),
      ...FACETS.flatMap((key) =>
        values(key).map((v) => ({
          id: `${key}:${v}`,
          kind: CHIP_KIND[key],
          label: chipLabel(key, v),
          remove: () => setFilter({ ...f, [key]: values(key).filter((x) => x !== v) }),
        })),
      ),
    ]
  })

  const open = (it: Item) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v)
  }
  const info = createInfo()
  const focused = () => {
    const el = scroll.ownerDocument.activeElement?.closest<HTMLElement>('[data-select]')
    const id = el?.dataset.select
    return el && id && scroll.contains(el) ? { id, anchor: el } : undefined
  }
  useActions(() => [{ id: 'info', label: '情報を表示 / 非表示', keys: 'I', run: () => info.toggle(focused()) }])
  const tile = (it: Item) => (
    <Tile
      item={it}
      size={size()}
      onOpen={() => open(it)}
      preview={preview(it, { clock: true })}
      onHover={(anchor, on) => (on ? info.enter({ id: it.id, anchor }) : info.exit(it.id, anchor))}
    />
  )
  const grid = (items: () => Item[]) => (
    <JustifiedList scroll={() => scroll} items={items()} ratio={(it) => it.ratio} height={HEIGHTS[size()]}>
      {tile}
    </JustifiedList>
  )

  return (
    <div class={styles.root}>
      <PageBar meta={meta()}>
        <Select label="並び順" options={SORTS} value={sort()} onChange={setSort} />
        <Segmented label="サイズ" options={SIZES} value={size()} onChange={(s) => setCardSize('all', s)} />
        <IconButton
          icon="subfolders"
          label="サブフォルダの項目も表示"
          pressed={flat()}
          onClick={() => setFlat(!flat())}
        />
        <IconButton
          icon="filter"
          label="絞り込み"
          pressed={filterOpen()}
          onClick={() => setFilterOpen(!filterOpen())}
        />
      </PageBar>
      <div ref={scroll} class={styles.main}>
        <SelectArea class={styles.content} order={order}>
          <Show when={chips().length}>
            <div class={styles.chips}>
              <For each={chips()}>
                {(c) => (
                  <Chip kind={c.kind} onRemove={c.remove} removeLabel={`「${c.label}」を解除`}>
                    {c.label}
                  </Chip>
                )}
              </For>
            </div>
          </Show>
          <Show when={total()} fallback={<EmptyState class={styles.empty} icon="grid" text="まだ項目がありません" />}>
            <Show
              when={pinned().length || folders().length || rest().length}
              fallback={
                <EmptyState
                  class={styles.empty}
                  icon="filter"
                  text="一致する項目がありません"
                  action={
                    <Button variant="quiet" onClick={() => setFilter(NO_FILTER)}>
                      絞り込みを解除
                    </Button>
                  }
                />
              }
            >
              <Show when={pinned().length}>
                <section class={styles.section} aria-label="ピン留め">
                  <h2 class={styles.heading}>
                    ピン留め<span class={styles.count}>{pinned().length}</span>
                  </h2>
                  {grid(pinned)}
                </section>
              </Show>
              <Show when={folders().length}>
                <section class={styles.folders} aria-label="フォルダ">
                  <For each={folders()}>
                    {(g) => (
                      <FolderCard
                        name={g.name}
                        count={lib().inGroup(g.id).length}
                        faces={facesOf(lib(), g.id).map((it) => thumbOf(it, 'S'))}
                        size={size()}
                        onOpen={() => page.open({ s: 'group', id: g.id })}
                      />
                    )}
                  </For>
                </section>
              </Show>
              <Show when={rest().length}>{grid(rest)}</Show>
            </Show>
          </Show>
        </SelectArea>
      </div>
      <Show when={filterOpen()}>
        <FilterColumn filter={filter()} onFilter={setFilter} facets={facets()} />
      </Show>
      <InfoPopover info={info} scope={() => scroll} onOpen={open} />
    </div>
  )
}
