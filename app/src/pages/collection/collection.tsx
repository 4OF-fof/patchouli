import { type Accessor, For, Show, createMemo, createSignal } from 'solid-js'
import { useHoverPreview } from '../../media/HoverPreview/HoverPreview'
import { JustifiedList } from '../../media/JustifiedList/JustifiedList'
import { sorter } from '../../model/filter'
import { type Item, NOTE_LABEL } from '../../model/library'
import { type CardSize, type Sort, cardSizeOf, prefs, setCardSize } from '../../model/prefs'
import { useFormats } from '../../plugins/formats'
import { Button } from '../../ui/Button/Button'
import { IconButton } from '../../ui/Button/IconButton'
import { Chip } from '../../ui/Chip/Chip'
import { Segmented } from '../../ui/Choice/Segmented'
import { Select } from '../../ui/Choice/Select'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { FilterColumn } from './FilterColumn'
import { type CollectionFilter, type FacetKey, NO_FILTER, chipLabel, facetsOf, filtering, matcher } from './filter'
import type { Info } from './info'
import { Tile } from './Tile'
import styles from './Collection.module.css'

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

const CHIP_KIND = { kinds: 'state', tags: 'tag', projects: 'project', ages: 'state' } as const

export interface CollectionOpts {
  /** カードのサイズを覚える page の種類 */
  kind: string
  /** 絞り込みの候補を数える項目 */
  items: Accessor<Item[]>
  facets: FacetKey[]
  /** 並び順の初期値。なければ設定の並び順 */
  sort?: Sort
}

/** 一覧系の page の並び順・カードのサイズ・絞り込み。 */
export function createCollection(o: CollectionOpts) {
  const formats = useFormats()
  const kindOf = (it: Item) => (it.note ? NOTE_LABEL : (formats().get(it.ext)?.name ?? 'その他'))
  const [sortBy, setSortBy] = createSignal<Sort>(o.sort ?? prefs().sort)
  const [filter, setFilter] = createSignal<CollectionFilter>(NO_FILTER)
  const [filterOpen, setFilterOpen] = createSignal(false)
  const match = createMemo(() => matcher(filter(), kindOf))
  const facets = createMemo(() => facetsOf(o.items(), kindOf, filter()).filter((f) => o.facets.includes(f.key)))
  const values = (key: FacetKey): readonly string[] => filter()[key]
  const chips = createMemo(() => {
    const f = filter()
    const name = f.name.trim()
    return [
      ...(name
        ? [{ id: 'name', kind: 'state' as const, label: `名前：${name}`, remove: () => setFilter({ ...f, name: '' }) }]
        : []),
      ...o.facets.flatMap((key) =>
        values(key).map((v) => ({
          id: `${key}:${v}`,
          kind: CHIP_KIND[key],
          label: chipLabel(key, v),
          remove: () => setFilter({ ...f, [key]: values(key).filter((x) => x !== v) }),
        })),
      ),
    ]
  })
  return {
    kind: o.kind,
    kindOf,
    sortBy,
    setSortBy,
    size: () => cardSizeOf(o.kind),
    setSize: (s: CardSize) => setCardSize(o.kind, s),
    filter,
    setFilter,
    filterOpen,
    toggleFilter: () => setFilterOpen(!filterOpen()),
    narrowed: () => filtering(filter()),
    match,
    /** 絞り込みに当たるものを並び順に並べる */
    arrange: (items: Item[]) => items.filter(match()).toSorted(sorter(sortBy(), kindOf)),
    facets,
    chips,
  }
}

export type Collection = ReturnType<typeof createCollection>

/** 帯に置く並び順とカードのサイズ。 */
export function ViewTools(props: { c: Collection }) {
  return (
    <>
      <Select label="並び順" options={SORTS} value={props.c.sortBy()} onChange={props.c.setSortBy} />
      <Segmented label="サイズ" options={SIZES} value={props.c.size()} onChange={props.c.setSize} />
    </>
  )
}

export function FilterToggle(props: { c: Collection }) {
  return <IconButton icon="filter" label="絞り込み" pressed={props.c.filterOpen()} onClick={props.c.toggleFilter} />
}

/** 右に開く絞り込みの列。 */
export function FilterSide(props: { c: Collection }) {
  return (
    <Show when={props.c.filterOpen()}>
      <FilterColumn filter={props.c.filter()} onFilter={props.c.setFilter} facets={props.c.facets()} />
    </Show>
  )
}

/** 絞り込みの条件の札。 */
export function FilterChips(props: { c: Collection }) {
  return (
    <Show when={props.c.chips().length}>
      <div class={styles.chips}>
        <For each={props.c.chips()}>
          {(x) => (
            <Chip kind={x.kind} onRemove={x.remove} removeLabel={`「${x.label}」を解除`}>
              {x.label}
            </Chip>
          )}
        </For>
      </div>
    </Show>
  )
}

/** 出す項目がないとき。絞り込んでいれば解除のボタンを添える */
export function NoMatch(props: { c: Collection }) {
  return (
    <Show
      when={props.c.narrowed()}
      fallback={<EmptyState class={styles.empty} icon="grid" text="まだ項目がありません" />}
    >
      <EmptyState
        class={styles.empty}
        icon="filter"
        text="一致する項目がありません"
        action={
          <Button variant="quiet" onClick={() => props.c.setFilter(NO_FILTER)}>
            絞り込みを解除
          </Button>
        }
      />
    </Show>
  )
}

export interface ItemGridProps {
  c: Collection
  items: Item[]
  scroll: () => HTMLElement
  /** カーソルを合わせて情報を出すとき */
  info?: Info
  /** ライブラリの外の項目（アーカイブの中など）。ホバー再生をしない */
  plain?: boolean
  onOpen: (it: Item) => void
}

/** 縦横比を保って段に並べたカード。 */
export function ItemGrid(props: ItemGridProps) {
  const preview = useHoverPreview()
  return (
    <JustifiedList scroll={props.scroll} items={props.items} ratio={(it) => it.ratio} height={HEIGHTS[props.c.size()]}>
      {(it) => (
        <Tile
          item={it}
          size={props.c.size()}
          onOpen={() => props.onOpen(it)}
          preview={props.plain ? undefined : preview(it, { clock: true })}
          onHover={(anchor, on) => (on ? props.info?.enter({ id: it.id, anchor }) : props.info?.exit(it.id, anchor))}
        />
      )}
    </JustifiedList>
  )
}

/** ピン留めした項目をピン留めした順に先へ分ける。 */
export const splitPinned = (items: Item[], pins: readonly string[]) => {
  const byId = new Map(items.map((it) => [it.id, it]))
  const pinned = pins.flatMap((id) => byId.get(id) ?? [])
  const on = new Set(pinned.map((it) => it.id))
  return { pinned, rest: items.filter((it) => !on.has(it.id)) }
}

export interface PinnedGridsProps extends Omit<ItemGridProps, 'items'> {
  pinned: Item[]
  rest: Item[]
}

/** 「ピン留め」と「その他」の段。ピン留めがなければ見出しを付けずに並べる。 */
export function PinnedGrids(props: PinnedGridsProps) {
  const grid = (items: () => Item[]) => (
    <ItemGrid c={props.c} items={items()} scroll={props.scroll} info={props.info} onOpen={props.onOpen} />
  )
  const section = (label: string, items: () => Item[]) => (
    <section class={styles.section} aria-label={label}>
      <h2 class={styles.heading}>
        {label}
        <span class={styles.count}>{items().length}</span>
      </h2>
      {grid(items)}
    </section>
  )
  return (
    <Show when={props.pinned.length} fallback={<Show when={props.rest.length}>{grid(() => props.rest)}</Show>}>
      {section('ピン留め', () => props.pinned)}
      <Show when={props.rest.length}>{section('その他', () => props.rest)}</Show>
    </Show>
  )
}

/** I キーで情報を開く項目。フォーカスしたカード */
export const focusedIn = (scroll: HTMLElement) => {
  const el = scroll.ownerDocument.activeElement?.closest<HTMLElement>('[data-select]')
  const id = el?.dataset.select
  return el && id && scroll.contains(el) ? { id, anchor: el } : undefined
}
