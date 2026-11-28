import { type Accessor, For, Show, createMemo, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useLibrary } from '../../app/services'
import { useHoverPreview } from '../../media/HoverPreview/HoverPreview'
import { JustifiedList } from '../../media/JustifiedList/JustifiedList'
import { sorter } from '../../model/filter'
import { type Item, type Library, NOTE_LABEL } from '../../model/library'
import { CARD_SIZES, type Sort, cardGapOf, cardSizeOf, prefs, setCardSize } from '../../model/prefs'
import { useFormats } from '../../plugins/formats'
import { Button } from '../../ui/Button/Button'
import { IconButton } from '../../ui/Button/IconButton'
import { Chip } from '../../ui/Chip/Chip'
import { Slider } from '../../ui/Choice/Slider'
import { SortButton } from '../../shell/band/SortButton'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { Slide } from '../../ui/Slide/Slide'
import { FilterColumn } from './FilterColumn'
import { type CollectionFilter, type FacetKey, NO_FILTER, chipLabel, facetsOf, filtering, matcher } from './filter'
import { Tile } from './Tile'
import styles from './Collection.module.css'

const SORTS: { value: Sort; label: string }[] = [
  { value: 'moved', label: '更新順' },
  { value: 'name', label: '名前順' },
  { value: 'kind', label: '種類順' },
]

const CHIP_KIND = { kinds: 'state', tags: 'tag', projects: 'project', ages: 'state', states: 'state' } as const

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
  const { lib } = useLibrary()
  const isDup = (it: Item) => lib().dups().has(it.id)
  const kindOf = (it: Item) => (it.note ? NOTE_LABEL : (formats().get(it.ext)?.name ?? 'その他'))
  const [sortBy, setSortBy] = createSignal<Sort>(o.sort ?? prefs().sort)
  const [filter, setFilter] = createSignal<CollectionFilter>(NO_FILTER)
  const [filterOpen, setFilterOpen] = createSignal(false)
  // 動かしているあいだの段の高さ。動かし終えたら設定に保存する
  const [sliding, setSliding] = createSignal<number>()
  const match = createMemo(() => matcher(filter(), kindOf, isDup))
  const facets = createMemo(() => facetsOf(o.items(), kindOf, isDup, filter()).filter((f) => o.facets.includes(f.key)))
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
    /** 段の高さ（px） */
    size: () => sliding() ?? cardSizeOf(o.kind),
    slideSize: setSliding,
    setSize: (px: number) => {
      setCardSize(o.kind, px)
      setSliding(undefined)
    },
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

/** 帯に置くカードのサイズ。 */
export function ViewTools(props: { c: Collection }) {
  return (
    <Slider
      label="カードのサイズ"
      steps={CARD_SIZES}
      value={props.c.size()}
      onInput={props.c.slideSize}
      onChange={props.c.setSize}
    />
  )
}

/** 帯に置く並び順のボタン。絞り込みのボタンの左に置く。 */
export function ItemSort(props: { c: Collection }) {
  return <SortButton options={SORTS} value={props.c.sortBy()} onChange={props.c.setSortBy} />
}

export function FilterToggle(props: { c: Collection }) {
  return <IconButton icon="filter" label="絞り込み" pressed={props.c.filterOpen()} onClick={props.c.toggleFilter} />
}

/** 右に開く絞り込みの列。 */
export function FilterSide(props: { c: Collection }) {
  return (
    <Slide open={props.c.filterOpen()} from="right">
      <FilterColumn filter={props.c.filter()} onFilter={props.c.setFilter} facets={props.c.facets()} />
    </Slide>
  )
}

/** 絞り込みの条件の札。左に絞り込んだ件数を、右端に解除のボタンを並べる。 */
export function FilterChips(props: { c: Collection; shown: number; total: number }) {
  return (
    <Show when={props.c.narrowed()}>
      <div class={styles.chips}>
        <span class={styles.count}>{`${props.shown} / ${props.total} 件`}</span>
        <For each={props.c.chips()}>
          {(x) => (
            <Chip kind={x.kind} onRemove={x.remove} removeLabel={`「${x.label}」を解除`}>
              {x.label}
            </Chip>
          )}
        </For>
        <Chip kind="action" onClick={() => props.c.setFilter(NO_FILTER)}>
          絞り込みを解除
        </Chip>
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
  /** ライブラリの外の項目（アーカイブの中など）。ホバー再生をしない */
  plain?: boolean
  onOpen: (it: Item) => void
}

/** 縦横比を保って段に並べたカード。 */
export function ItemGrid(props: ItemGridProps) {
  const preview = useHoverPreview()
  const { lib } = useLibrary()
  // ひとつ前のライブラリ。そこになかった項目を、新しく加わった項目とする
  const libs = createMemo((p?: readonly [Library | undefined, Library]) => [p?.[1], lib()] as const)
  return (
    <JustifiedList
      scroll={props.scroll}
      items={props.items}
      ratio={(it) => it.ratio}
      key={(it) => it.id}
      fresh={(it) => !libs()[0]?.byId.has(it.id)}
      height={props.c.size()}
      gap={cardGapOf(props.c.size())}
    >
      {(it) => (
        <Tile
          item={it}
          size={props.c.size()}
          onOpen={() => props.onOpen(it)}
          preview={props.plain ? undefined : preview(it, { clock: true })}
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

/** 段の見出し。名前と件数を左に置き、右に罫線を引く。 */
export function Heading(props: { label: string; count: number; class?: string }) {
  return (
    <div class={[styles.heading, props.class]}>
      <h2 class={styles.title}>
        {props.label}
        <span class={styles.count}>{props.count}</span>
      </h2>
      <span class={styles.rule} aria-hidden="true" />
    </div>
  )
}

/** 見出しと件数を付けた段。 */
export function Section(props: { label: string; count: number; children?: JSX.Element }) {
  return (
    <section class={styles.section} aria-label={props.label}>
      <Heading label={props.label} count={props.count} />
      {props.children}
    </section>
  )
}

/** グループやフォルダのカードの段。 */
export function FolderSection(props: { label: string; count: number; children?: JSX.Element }) {
  return (
    <Section label={props.label} count={props.count}>
      <div class={styles.folders} data-reflow>
        {props.children}
      </div>
    </Section>
  )
}

export interface PinnedGridsProps extends Omit<ItemGridProps, 'items'> {
  pinned: Item[]
  rest: Item[]
  /** ピン留めがなくても「その他」の見出しを付けるか。上にグループやフォルダの段があるときに付ける */
  titled?: boolean
}

/** 「ピン留め」と「その他」の段。ピン留めがなく titled でもなければ、見出しを付けずに並べる。 */
export function PinnedGrids(props: PinnedGridsProps) {
  const grid = (items: () => Item[]) => (
    <ItemGrid c={props.c} items={items()} scroll={props.scroll} plain={props.plain} onOpen={props.onOpen} />
  )
  const rest = () => (
    <Show when={props.rest.length}>
      <Section label="その他" count={props.rest.length}>
        {grid(() => props.rest)}
      </Section>
    </Show>
  )
  return (
    <Show
      when={props.pinned.length}
      fallback={
        <Show when={props.titled} fallback={<Show when={props.rest.length}>{grid(() => props.rest)}</Show>}>
          {rest()}
        </Show>
      }
    >
      <Section label="ピン留め" count={props.pinned.length}>
        {grid(() => props.pinned)}
      </Section>
      {rest()}
    </Show>
  )
}
