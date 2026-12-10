import { type Accessor, Show, createMemo, createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useLibrary, useNav } from '../../app/services'
import { useHoverPreview } from '../../media/HoverPreview/HoverPreview'
import { JustifiedList } from '../../media/JustifiedList/JustifiedList'
import {
  type Condition,
  type Facts,
  type Field,
  NO_CONDITION,
  matcher,
  narrowing,
  simpleOf,
} from '../../model/condition'
import { sorter } from '../../model/filter'
import { isFolderItem, splitType } from '../../model/folder'
import { type Item, NOTE_LABEL } from '../../model/library'
import { CARD_SIZES, type Sort, cardGapOf, cardSizeOf, prefs, setCardSize } from '../../model/prefs'
import { useFormats } from '../../plugins/formats'
import { Button, Chip, EmptyState, IconButton, Slide, Slider } from '@patchouli/ui'
import { SortButton } from '../../shell/band/SortButton'
import { usePage } from '../../shell/page'
import type { OpenIn } from '../../shell/tabs/newTab'
import { ConditionChips } from './ConditionChips'
import { FilterColumn } from './FilterColumn'
import { byFieldLabel, choicesOf, chipsOf, facetsOf, pluginFieldsIn } from './filter'
import { Tile } from './Tile'
import styles from './Collection.module.css'

const SORTS: { value: Sort; label: string }[] = [
  { value: 'moved', label: '更新順' },
  { value: 'name', label: '名前順' },
  { value: 'kind', label: '種類順' },
]

export interface CollectionOpts {
  /** カードのサイズを覚える page の種類 */
  kind: string
  /** 絞り込みの候補を数える項目 */
  items: Accessor<Item[]>
  /** 本体の段。プラグインの段は、items の項目が値を持つものを後ろに足す。空なら絞り込まない */
  facets: Field[]
  /** 並び順の初期値。なければ設定の並び順 */
  sort?: Sort
  /** 絞り込みの初期値 */
  filter?: Condition
}

const NO_VALUES: readonly string[] = []

/** 絞り込みと並び順を当てるもの */
export interface Arranger {
  /** 絞り込みに当たるか */
  match: (it: Item) => boolean
  /** 絞り込みに当たるものを並び順に並べる */
  arrange: (items: Item[]) => Item[]
}

/** 種類と重複の見分け方、フォルダの名前と並び、プラグインの段の値。条件を当てるときと札に出すときに使う */
export function useFacts(): Facts {
  const formats = useFormats()
  const { lib, filters } = useLibrary()
  return {
    kindOf: (it: Item) =>
      it.note
        ? NOTE_LABEL
        : (formats().get(it.ext)?.name ?? (isFolderItem(it.ext) ? splitType(it.ext).kind : 'その他')),
    isDup: (it: Item) => lib().dups().has(it.id),
    folderName: (id) => lib().placeName({ folder: id }) ?? undefined,
    foldersOf: (it: Item) =>
      it.folder
        ? lib()
            .folderPath(it.folder)
            .map((f) => f.id)
        : [],
    pluginValues: (it, f) => filters().get(it.id)?.get(f) ?? NO_VALUES,
    pluginFields: (it) => [...(filters().get(it.id)?.keys() ?? [])],
  }
}

/** 一覧系の page の並び順・カードのサイズ・絞り込み。 */
export function createCollection(o: CollectionOpts) {
  const facts = useFacts()
  const { filterFields } = useLibrary()
  const [sortBy, setSortBy] = createSignal<Sort>(o.sort ?? prefs().sort)
  const [filter, setFilter] = createSignal<Condition>(o.filter ?? NO_CONDITION)
  const [filterOpen, setFilterOpen] = createSignal(false)
  // 普段の列で表せない条件で開いたときだけ、詳細な絞り込みで開く。切り替えはタブを閉じるまで覚える
  const [detailed, setDetailed] = createSignal(!simpleOf(o.filter ?? NO_CONDITION))
  // 動かしているあいだの段の高さ。動かし終えたら設定に保存する
  const [sliding, setSliding] = createSignal<number>()
  const arrangerOf = (f: Condition, s: Sort): Arranger => {
    const match = matcher(f, facts)
    return { match, arrange: (items) => items.filter(match).toSorted(sorter(s, facts.kindOf)) }
  }
  const arranger = createMemo(() => arrangerOf(filter(), sortBy()))
  const shownFields = createMemo((): Field[] =>
    o.facets.length ? [...o.facets, ...pluginFieldsIn(o.items(), facts, filter())] : [],
  )
  // 詳細な絞り込みでは、一覧の項目が値を持たないプラグインの段も選べる
  const allFields = createMemo((): Field[] =>
    o.facets.length ? [...new Set([...shownFields(), ...filterFields().toSorted(byFieldLabel)])] : [],
  )
  const facets = createMemo(() => facetsOf(o.items(), facts, filter(), shownFields()))
  const chips = createMemo(() => chipsOf(filter(), setFilter, facts.folderName))
  return {
    kind: o.kind,
    kindOf: facts.kindOf,
    facts,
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
    setFilterOpen,
    toggleFilter: () => setFilterOpen(!filterOpen()),
    detailed,
    setDetailed,
    narrowed: () => narrowing(filter()),
    match: () => arranger().match,
    /** 詳細な絞り込みで値を選ぶ候補 */
    choices: (f: Field) => choicesOf(o.items(), facts, filter(), f),
    /** 詳細な絞り込みで選べる段 */
    fields: allFields,
    /** 絞り込みに当たるものを並び順に並べる */
    arrange: (items: Item[]) => arranger().arrange(items),
    arranger,
    /** 今の絞り込みと並び順を当てるものを、呼ぶたびにその時点のライブラリで作る。一覧を閉じたあとも使える */
    frozen: () => {
      const f = filter()
      const s = sortBy()
      return () => arrangerOf(f, s)
    },
    facets,
    chips,
  }
}

export type Collection = ReturnType<typeof createCollection>

/** 一覧に出す項目。ピン留めしたものと、そのほか */
export interface Rows {
  pinned: Item[]
  rest: Item[]
}

const idsOf = (r: Rows) => [...r.pinned, ...r.rest].map((it) => it.id)

/**
 * 一覧に出す項目と、そこから素材を開く処理。rowsOf は、絞り込みと並び順 a と画面の状態 s から項目を並べる。
 * 開いた素材の前後の並びは、開いたときの a と s のまま、ライブラリが変わるたびに rowsOf で作り直す。
 * 一覧を閉じたあとも呼ぶので、rowsOf は画面の中で作ったメモを読まず、ライブラリから直に読む
 */
export function createRows<S>(c: Collection, state: Accessor<S>, rowsOf: (a: Arranger, s: S) => Rows) {
  const nav = useNav()
  const page = usePage()
  const rows = createMemo(() => rowsOf(c.arranger(), state()))
  const order = createMemo(() => idsOf(rows()))
  const open = (it: Item, o?: OpenIn) => {
    const s = state()
    const a = c.frozen()
    const v = nav.itemView(it.id, order(), { live: () => idsOf(rowsOf(a(), s)) })
    if (v) page.open(v, o)
  }
  return { rows, order, open }
}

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

export interface FilterSideProps {
  c: Collection
  /** 列の見出しの右に置くボタン */
  tools?: JSX.Element
  /** 列の下端に置くもの */
  foot?: JSX.Element
}

/** 右に開く絞り込みの列。 */
export function FilterSide(props: FilterSideProps) {
  return (
    <Slide open={props.c.filterOpen()} from="right">
      <FilterColumn
        filter={props.c.filter()}
        onFilter={props.c.setFilter}
        facets={props.c.facets()}
        fields={props.c.fields()}
        choices={props.c.choices}
        folderName={props.c.facts.folderName}
        detailed={props.c.detailed()}
        onDetailed={props.c.setDetailed}
        tools={props.tools}
        foot={props.foot}
      />
    </Slide>
  )
}

/** 絞り込みの条件の札。左に絞り込んだ件数を、右端に解除のボタンを並べる。 */
export function FilterChips(props: { c: Collection; shown: number; total: number }) {
  return (
    <Show when={props.c.narrowed()}>
      <div class={styles.chips}>
        <span class={styles.count}>{`${props.shown} / ${props.total} 件`}</span>
        <ConditionChips chips={props.c.chips()} removable />
        <Chip kind="action" onClick={() => props.c.setFilter(NO_CONDITION)}>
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
      fallback={<EmptyState class={styles.empty} icon="grid" text="項目はまだありません" />}
    >
      <EmptyState
        class={styles.empty}
        icon="filter"
        text="一致する項目がありません"
        action={
          <Button variant="quiet" onClick={() => props.c.setFilter(NO_CONDITION)}>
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
  /** カードをドラッグしてフォルダへ移せる */
  movable?: boolean
  /** o は、中クリックで新しいタブに開くとき */
  onOpen: (it: Item, o?: OpenIn) => void
}

/** 縦横比を保って段に並べたカード。 */
export function ItemGrid(props: ItemGridProps) {
  const preview = useHoverPreview()
  const { lib } = useLibrary()
  // ひとつ前の項目の表。そこになかった項目を、新しく加わった項目とする
  const ids = createMemo(
    (p?: readonly [ReadonlyMap<string, Item> | undefined, ReadonlyMap<string, Item>]) => [p?.[1], lib().byId] as const,
  )
  return (
    <JustifiedList
      scroll={props.scroll}
      items={props.items}
      ratio={(it) => it.ratio}
      key={(it) => it.id}
      fresh={(it) => !ids()[0]?.has(it.id)}
      height={props.c.size()}
      gap={cardGapOf(props.c.size())}
    >
      {(it) => (
        <Tile
          item={it}
          size={props.c.size()}
          onOpen={(o) => props.onOpen(it, o)}
          preview={props.plain ? undefined : preview(it, { clock: true })}
          movable={props.movable}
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
    <ItemGrid
      c={props.c}
      items={items()}
      scroll={props.scroll}
      plain={props.plain}
      movable={props.movable}
      onOpen={props.onOpen}
    />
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
