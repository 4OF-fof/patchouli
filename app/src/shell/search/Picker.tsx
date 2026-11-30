import { Loading, Show, createEffect, createMemo, createSignal, createUniqueId } from 'solid-js'
import { Button } from '@patchouli/ui'
import { type Item, type Library, type Place, newerFirst, samePlace } from '../../model/library'
import type { Chip, SearchFn } from '../../model/search'
import { type Hint, Palette, type PaletteChip } from './Palette'
import { createItemQuery, peek } from './query'
import { type Row, Results, Tiles, optionId } from './Results'

export interface PickerProps {
  lib: Library
  search: SearchFn
  /** 埋め込む素材を選ぶとき。サムネイルを大きく並べ、ノートは出さない */
  embed?: boolean
  /**
   * プラグインに素材を選ばせるとき。埋め込みと同じく並べ、title は入力欄に出す。exts があれば、その拡張子の素材だけを出す。
   * multiple なら、クリックと Enter で選択を切り替え、Ctrl Enter か下の帯のボタンで onPickMany に渡す
   */
  pick?: { title?: string; exts?: string[]; multiple?: boolean }
  /** このフォルダの項目を先に出す */
  place?: Place
  /** 出さない項目（リンク元のノート） */
  exclude?: string
  /** 開いたときの入力 */
  query?: string
  onPick: (it: Item) => void
  onPickMany?: (items: Item[]) => void
  onCreate?: (name: string) => void
  onClose: () => void
}

const LINK = 8
const COLUMNS = 5
// 素材は、終わり近くまでスクロールするたびに PAGE 件ずつ足して出す
const PAGE = COLUMNS * 4

const chipKind = (c: Chip): PaletteChip['kind'] =>
  c.filter.kind === 'tag' ? 'tag' : c.filter.kind === 'place' ? 'project' : 'state'

/** ノートからリンクする項目や埋め込む素材を選ぶパレット。 */
export function Picker(props: PickerProps) {
  const listId = createUniqueId()
  const [idx, setIdx] = createSignal(0)
  const [shown, setShown] = createSignal(PAGE)
  const lib = () => props.lib
  const q = createItemQuery({ lib, search: props.search, active: () => true, initial: props.query })
  createEffect(
    () => [q.query(), q.chips()],
    () => {
      setIdx(0)
      setShown(PAGE)
    },
  )
  const tiles = () => !!props.embed || !!props.pick
  const many = () => !!props.pick?.multiple
  const [chosen, setChosen] = createSignal<Item[]>([])
  const isChosen = (it: Item) => chosen().some((x) => x.id === it.id)
  const toggle = (it: Item) =>
    setChosen((xs) => (xs.some((x) => x.id === it.id) ? xs.filter((x) => x.id !== it.id) : [...xs, it]))
  // 何も選んでいなければ、いまの素材を選んだことにする
  const confirm = () => {
    const current = peek(items)?.[idx()]?.it
    const list = chosen().length ? chosen() : current ? [current] : []
    if (list.length) props.onPickMany?.(list)
  }
  const pick = (it: Item) => (many() ? toggle(it) : props.onPick(it))
  const exts = () => props.pick?.exts?.map((e) => e.toLowerCase())
  const ok = (it: Item) =>
    it.id !== props.exclude && (!tiles() || !it.note) && (!exts() || !!exts()?.includes(it.ext.toLowerCase()))
  const near = (it: Item) => (props.place && samePlace(it, props.place) ? 0 : 1)
  const found = createMemo(() => {
    const asked = q.query().trim() || q.chips().length
    const list = asked
      ? q.found().filter((f) => ok(f.it))
      : lib()
          .items.filter(ok)
          .toSorted(newerFirst)
          .map((it) => ({ it, hit: undefined }))
    return list.toSorted((a, b) => near(a.it) - near(b.it))
  })
  const items = createMemo(() => found().slice(0, tiles() ? shown() : LINK))
  const rows = createMemo<Row[]>(() => {
    const out: Row[] = q.typed().map((c) => ({ type: 'filter', c }))
    for (const f of items()) out.push({ type: 'item', it: f.it, hit: f.hit })
    const text = q.query().trim()
    if (text && props.onCreate && !q.parsed().loose.length && !q.chips().length) out.push({ type: 'create', q: text })
    return out
  })
  const count = () => (tiles() ? (peek(items)?.length ?? 0) : (peek(rows)?.length ?? 0))
  const more = () => {
    if (tiles() && shown() < found().length) setShown(shown() + PAGE)
  }

  const run = (r: Row | undefined) => {
    if (r?.type === 'filter') q.commit(r.c)
    else if (r?.type === 'item') props.onPick(r.it)
    else if (r?.type === 'create') props.onCreate?.(r.q)
  }
  const moveBy = (by: number) => {
    const n = count()
    if (!n) return
    const next = Math.max(0, Math.min(n - 1, idx() + by))
    setIdx(next)
    if (next >= n - COLUMNS) more()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return
    if (e.key === 'Backspace' && !q.query() && q.chips().length) {
      e.preventDefault()
      q.setChips(q.chips().slice(0, -1))
    } else if (e.key === 'Tab') {
      const c = q.typed()[0]
      if (!c) return
      e.preventDefault()
      q.commit(c)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = tiles() ? COLUMNS : 1
      moveBy(e.key === 'ArrowDown' ? step : -step)
    } else if (tiles() && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !q.query()) {
      e.preventDefault()
      moveBy(e.key === 'ArrowRight' ? 1 : -1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const text = q.query().trim()
      if ((e.ctrlKey || e.metaKey) && text && props.onCreate && !tiles()) props.onCreate(text)
      else if ((e.ctrlKey || e.metaKey) && many()) confirm()
      else if (tiles()) {
        const it = peek(items)?.[idx()]?.it
        if (it) pick(it)
      } else run(peek(rows)?.[idx()])
    }
  }

  const hints = (): Hint[] =>
    many()
      ? [
          ['↑ ↓ ← →', '移動'],
          ['Enter', '選択を切り替え'],
          ['Ctrl Enter', '決定'],
          ['Esc', '閉じる'],
        ]
      : tiles()
        ? [
            ['↑ ↓ ← →', '選択'],
            ['Enter', props.pick ? '決定' : '埋め込む'],
            ['Esc', '閉じる'],
          ]
        : [
            ['Enter', 'リンク'],
            ...(props.onCreate ? [['Ctrl Enter', 'ノートを作成'] satisfies Hint] : []),
            ['Esc', '閉じる'],
          ]

  return (
    <Loading>
      <Palette
        label={props.pick ? (props.pick.title ?? '素材を選択') : props.embed ? '埋め込む素材を選択' : 'リンク先を選択'}
        badge={props.pick ? undefined : props.embed ? '埋め込み' : 'リンク'}
        placeholder={
          props.pick
            ? (props.pick.title ?? '素材を検索')
            : props.embed
              ? '埋め込む素材を検索'
              : 'リンクするノートや素材を検索'
        }
        chips={q.chips().map((c) => ({ label: c.label, kind: chipKind(c) }))}
        onRemoveChip={q.removeChip}
        query={q.query()}
        listId={listId}
        activeId={count() ? optionId(listId, idx()) : undefined}
        wide={tiles()}
        hints={hints()}
        syntax="# タグ　@ 場所　. 種類　- 除外"
        action={
          <Show when={many()}>
            <Button variant="primary" size="sm" disabled={!chosen().length} onClick={confirm}>
              {chosen().length} 件を選択
            </Button>
          </Show>
        }
        results={
          tiles() ? (
            <Tiles
              id={listId}
              lib={lib()}
              items={items().map((f) => f.it)}
              total={found().length}
              filters={q.typed()}
              selected={idx()}
              checked={many() ? isChosen : undefined}
              onPick={pick}
              onFilter={q.commit}
            />
          ) : (
            <Results id={listId} lib={lib()} rows={rows()} selected={idx()} terms={q.terms()} onRun={run} />
          )
        }
        onMore={more}
        onQueryInput={(text) => q.setQuery(text)}
        onKeyDown={onKeyDown}
        onClose={props.onClose}
      />
    </Loading>
  )
}
