import { For, Show, createEffect } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { clock } from '../../media/PlayerBar/clock'
import { FolderItemCard } from '../../media/FolderItemCard/FolderItemCard'
import { Thumb } from '../../media/Thumb/Thumb'
import { type Folder, isFolderItem } from '../../model/folder'
import { type Item, type Library, thumbOf } from '../../model/library'
import { type Candidate, type Hit, type Range, foldMap } from '../../model/search'
import { Icon, type IconName, type IconRef, Kbd } from '@patchouli/ui'
import type { Action } from '../actions'
import { type OpenIn, middleClick } from '../tabs/newTab'
import styles from './Results.module.css'

export type Row =
  | { type: 'action'; a: Action }
  | { type: 'folder'; f: Folder }
  | { type: 'tag'; tag: string; n: number }
  /** 打っている途中の「#」「@」「.」「-」に合う、絞り込みの候補 */
  | { type: 'filter'; c: Candidate }
  /** hit は、検索で当たったときのフォルダ・当たりの説明・印を付ける範囲 */
  | { type: 'item'; it: Item; hit?: Hit }
  /** 何も入力していないときに出す、最近開いた項目 */
  | { type: 'recent'; it: Item }
  /** 内容での検索で当たった項目。at は当たった区間の始まり（秒） */
  | { type: 'hit'; it: Item; at?: number }
  | { type: 'create'; q: string }

const SECTION: Record<Row['type'], string> = {
  action: '操作',
  folder: 'フォルダ',
  tag: 'タグ',
  filter: '絞り込み',
  item: '項目',
  recent: '最近開いた項目',
  hit: '内容で一致',
  create: '',
}

/** ranges（UTF-16 の位置で、重ならず並ぶ）に印を付ける */
function ranged(text: string, ranges: Range[] = []): JSX.Element {
  const out: JSX.Element[] = []
  let at = 0
  for (const [a, b] of ranges) {
    if (a > at) out.push(text.slice(at, a))
    out.push(<mark>{text.slice(a, b)}</mark>)
    at = b
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}

/** terms は fold したもの。表記の違う元の文字列の、当たったところに印を付ける */
function marked(text: string, terms: string[]): JSX.Element {
  const m = foldMap(text)
  const on = Array.from({ length: text.length }, () => false)
  for (const t of terms.filter(Boolean)) {
    for (let i = m.text.indexOf(t); i >= 0; i = m.text.indexOf(t, i + t.length))
      on.fill(true, m.from[i], m.to[i + t.length - 1])
  }
  const out: JSX.Element[] = []
  let i = 0
  while (i < text.length) {
    let j = i
    while (j < text.length && on[j] === on[i]) j++
    out.push(on[i] ? <mark>{text.slice(i, j)}</mark> : text.slice(i, j))
    i = j
  }
  return out
}

/** フォルダとタグ。検索で当たったときは、当たりの説明も添える */
function Where(props: { lib: Library; it: Item; hit?: Hit }) {
  const place = () => (props.hit ? props.hit.place : props.lib.placeName(props.it))
  return (
    <>
      {place() ? ranged(place() ?? '', props.hit?.marks.place) : 'フォルダなし'}
      <Show when={props.it.tags.length}>
        {'・'}
        <For each={props.it.tags}>
          {(t, i) => <span class={styles.tag}># {ranged(t, props.hit?.marks.tags[i()])}</span>}
        </For>
      </Show>
      <Show when={props.hit?.why}>
        {(why) => (
          <>
            {'・'}
            {ranged(why(), props.hit?.marks.why)}
          </>
        )}
      </Show>
    </>
  )
}

const filterIcon = (c: Candidate, lib: Library): IconName =>
  c.filter.kind === 'tag'
    ? 'hash'
    : c.filter.kind === 'place'
      ? lib.folderBy.get(c.filter.place.folder ?? '')?.type === null
        ? 'group'
        : 'project'
      : c.filter.kind === 'ext'
        ? 'file'
        : 'minus'

const filterTitle = (c: Candidate, terms: string[]) =>
  c.filter.kind === 'not' ? (
    `「${c.label}」を含む項目を除外`
  ) : (
    <>
      {c.filter.kind === 'tag' ? '# ' : ''}
      {marked(c.label, terms)} で絞り込み
    </>
  )

/** 行と格子の項目に付ける ID。入力欄の aria-activedescendant に使う */
export const optionId = (list: string, i: number) => `${list}-${i}`

interface OptionProps {
  id: string
  selected: boolean
  class: string
  /** 中クリックで新しいタブに開けるもの */
  page?: boolean
  /** 複数を選ぶときの、選んだかどうか */
  checked?: boolean
  onRun: (o?: OpenIn) => void
  children: JSX.Element
}

// キー操作は検索欄の ↑ ↓ Enter が受け持つ（combobox）ので、行はマウスで押せるだけにする
function Option(props: OptionProps) {
  let el!: HTMLButtonElement
  createEffect(
    () => props.selected,
    (on) => {
      if (on) el.scrollIntoView({ block: 'nearest' })
    },
  )
  return (
    <button
      ref={el}
      type="button"
      role="option"
      tabindex="-1"
      id={props.id}
      aria-selected={props.selected ? 'true' : 'false'}
      aria-checked={props.checked === undefined ? undefined : props.checked ? 'true' : 'false'}
      class={props.class}
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => props.onRun()}
      {...middleClick((o) => props.page && props.onRun(o))}
    >
      {props.children}
    </button>
  )
}

const lead = (icon: IconRef) => (
  <span class={styles.lead}>
    <Icon name={icon} size={16} />
  </span>
)
/** 行のサムネイルは小さく、ノートの名前は入りきらないので、ノートには決まった印を出す。 */
const thumb = (it: Item) => (
  <span class={styles.thumb}>
    <Thumb {...(it.note ? { id: it.id, mark: 'note' as const } : thumbOf(it, 'S'))} menu={false} />
  </span>
)
const text = (title: JSX.Element, sub?: JSX.Element) => (
  <span class={styles.text}>
    <span class={styles.title}>{title}</span>
    <Show when={sub}>
      <span class={styles.sub}>{sub}</span>
    </Show>
  </span>
)
export interface ResultsProps {
  /** 結果の一覧の ID */
  id: string
  lib: Library
  rows: Row[]
  selected: number
  terms: string[]
  /** あれば、見出しに件数を添える */
  counts?: Partial<Record<Row['type'], number>>
  /** o は、中クリックで新しいタブに開くとき */
  onRun: (r: Row, o?: OpenIn) => void
}

/** 種類ごとの段に分けた結果。 */
export function Results(props: ResultsProps) {
  return (
    <div id={props.id} role="listbox" aria-label="検索結果" class={styles.list}>
      <Show when={props.rows.length} fallback={<p class={styles.none}>一致する項目がありません</p>}>
        <For each={props.rows}>
          {(r, i) => {
            const sel = () => i() === props.selected
            const enter = () => (sel() ? <span class={styles.enter}>Enter</span> : undefined)
            const head = () => {
              const prev = props.rows[i() - 1]
              if (prev?.type === r.type) return undefined
              if (r.type === 'create') return prev && <div class={styles.sep} aria-hidden="true" />
              const n = props.counts?.[r.type]
              return (
                <div class={styles.heading} aria-hidden="true">
                  {SECTION[r.type]}
                  <Show when={n !== undefined}>
                    <span class={styles.count}>{n} 件</span>
                  </Show>
                </div>
              )
            }
            const option = (children: JSX.Element, page?: boolean) => (
              <Option
                id={optionId(props.id, i())}
                selected={sel()}
                class={styles.row}
                page={page}
                onRun={(o) => props.onRun(r, o)}
              >
                {children}
              </Option>
            )
            return (
              <>
                {head()}
                {r.type === 'action'
                  ? option(
                      <>
                        {lead(r.a.icon ?? 'chevron')}
                        {text(marked(r.a.label, props.terms))}
                        <Show when={r.a.keys}>{(k) => <Kbd keys={k()} />}</Show>
                      </>,
                    )
                  : r.type === 'filter'
                    ? option(
                        <>
                          {lead(filterIcon(r.c, props.lib))}
                          {text(filterTitle(r.c, props.terms), r.c.sub)}
                          <span class={styles.aside}>{r.c.n} 件</span>
                        </>,
                      )
                    : r.type === 'folder'
                      ? option(
                          <>
                            {lead(r.f.type === null ? 'group' : 'project')}
                            {text(
                              marked(r.f.name, props.terms),
                              `${props.lib.inFolder(r.f.id).length} 件・最終更新 ${r.f.touched}`,
                            )}
                            {enter()}
                          </>,
                          true,
                        )
                      : r.type === 'tag'
                        ? option(
                            <>
                              {lead('hash')}
                              {text(marked(r.tag, props.terms), `${r.n} 件`)}
                              {enter()}
                            </>,
                            true,
                          )
                        : r.type === 'create'
                          ? option(
                              <>
                                {lead('plus')}
                                {text(r.q ? `ノート「${r.q}」を作成` : '新しいノートを作成')}
                                <Kbd keys="Ctrl Enter" />
                              </>,
                            )
                          : option(
                              <>
                                {thumb(r.it)}
                                {text(
                                  r.type === 'item' && r.hit ? ranged(r.it.name, r.hit.marks.name) : r.it.name,
                                  <Where lib={props.lib} it={r.it} hit={r.type === 'item' ? r.hit : undefined} />,
                                )}
                                <Show when={r.type === 'hit' && r.at !== undefined}>
                                  <span class={styles.aside}>{clock(r.type === 'hit' ? (r.at ?? 0) : 0)} から</span>
                                </Show>
                                {enter()}
                              </>,
                              true,
                            )}
              </>
            )
          }}
        </For>
      </Show>
    </div>
  )
}

export interface TilesProps {
  id: string
  lib: Library
  items: Item[]
  /** 一致した素材の数。items は、そのうち表示した分 */
  total: number
  /** 絞り込みの候補。格子の上に札で並べる */
  filters: Candidate[]
  selected: number
  /** 複数を選ぶときの、選んだかどうか */
  checked?: (it: Item) => boolean
  onPick: (it: Item) => void
  onFilter: (c: Candidate) => void
}

/** 埋め込む素材を選ぶときの、大きなサムネイルの格子。 */
export function Tiles(props: TilesProps) {
  return (
    <div class={styles.tiles}>
      <Show when={props.filters.length}>
        <div class={styles.filters}>
          <span class={styles.filtersLabel}>絞り込み</span>
          <For each={props.filters}>
            {(c) => (
              <button
                type="button"
                class={styles.filter}
                data-kind={c.filter.kind}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => props.onFilter(c)}
              >
                {c.filter.kind === 'tag' ? `# ${c.label}` : c.label}
                <span class={styles.count}>{c.n} 件</span>
              </button>
            )}
          </For>
        </div>
      </Show>
      <div class={styles.heading} aria-hidden="true">
        素材<span class={styles.count}>{props.total} 件</span>
      </div>
      <div id={props.id} role="listbox" aria-label="検索結果" class={styles.grid}>
        <For each={props.items} fallback={<p class={styles.none}>一致する素材がありません</p>}>
          {(it, i) => (
            <Option
              id={optionId(props.id, i())}
              selected={i() === props.selected}
              checked={props.checked?.(it)}
              class={styles.tile}
              onRun={() => props.onPick(it)}
            >
              <span class={styles.tileThumb}>
                <Show when={isFolderItem(it.ext)} fallback={<Thumb {...thumbOf(it, 'M')} menu={false} card={it} />}>
                  <FolderItemCard item={it} menu={false} />
                </Show>
                <Show when={props.checked?.(it)}>
                  <span class={styles.tileCheck}>
                    <Icon name="check" size={12} />
                  </span>
                </Show>
              </span>
              <span class={styles.tileName}>{it.name}</span>
              <span class={styles.tileSub}>{props.lib.placeName(it) ?? 'フォルダなし'}</span>
            </Option>
          )}
        </For>
      </div>
    </div>
  )
}

/** キーでだけ実行する操作。選べる行にはせず、キーを添えて並べる */
export function KeyOnly(props: { actions: Action[] }) {
  return (
    <div class={styles.keys}>
      <div class={styles.heading}>キーボード操作</div>
      <ul class={styles.keyList}>
        <For each={props.actions}>
          {(a) => (
            <li class={styles.keyRow}>
              <span class={styles.title}>{a.label}</span>
              <Kbd keys={a.keys ?? ''} />
            </li>
          )}
        </For>
      </ul>
    </div>
  )
}
