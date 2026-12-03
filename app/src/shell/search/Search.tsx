import { Loading, createEffect, createMemo, createSignal, createUniqueId, latest } from 'solid-js'
import type { AutoTagActions, ContentSearch } from '../../backend/types'
import { Spinner } from '@patchouli/ui'
import type { Library } from '../../model/library'
import { type Candidate, type Chip, type SearchFn, commandScore, fold, recentItems } from '../../model/search'
import type { Action } from '../actions'
import type { Into, OpenIn } from '../tabs/newTab'
import { type Hint, Palette, type PaletteChip } from './Palette'
import { createItemQuery, loadOn, peek } from './query'
import { KeyOnly, type Row, Results, optionId } from './Results'
import styles from './Search.module.css'

export type SearchMode = 'search' | 'command' | 'prompt'

export interface SearchProps {
  mode: SearchMode
  /** 開いたときの入力 */
  query?: string
  lib: Library
  /** なければ、項目を探さない */
  search?: SearchFn
  /** 操作中の page の操作を先に、全体の操作をあとに並べたもの */
  actions: () => Action[]
  /** 最近開いた項目の ID。新しい順。検索欄が空のときに出す */
  recent?: string[]
  contentSearch?: ContentSearch
  autoTag?: AutoTagActions
  onOpenFolder: (id: string, o: OpenIn) => void
  onOpenTag: (tag: string, o: OpenIn) => void
  /** at は、内容での検索で当たった区間の始まり（秒） */
  onOpenItem: (id: string, o: OpenIn & { at?: number }) => void
  onCreate: (name: string | undefined, o: OpenIn) => void
  /** 新しいタブを開くときの開く先。選んだものはそこに開く */
  into?: Into
  onClose: () => void
}

const RECENT = 8
// 項目は、終わり近くまでスクロールするたびに PAGE 件ずつ足して出す
const PAGE = 30

const SYNTAX = '# タグ　@ 場所　. 種類　- 除外　> 操作'

const chipKind = (c: Chip): PaletteChip['kind'] =>
  c.filter.kind === 'tag' ? 'tag' : c.filter.kind === 'place' ? 'folder' : 'state'

const enabled = (a: Action) => a.enabled?.() ?? true

/** 検索パレット。項目・操作・内容（AI）を探す。 */
export function Search(props: SearchProps) {
  const listId = createUniqueId()
  const [mode, setMode] = createSignal<SearchMode>(props.mode)
  const [idx, setIdx] = createSignal(0)
  const [shown, setShown] = createSignal(PAGE)
  const lib = () => props.lib
  const q = createItemQuery({
    lib,
    search: props.search,
    recent: () => props.recent,
    active: () => mode() === 'search',
    initial: props.query,
  })
  createEffect(
    () => [mode(), q.query(), q.chips()],
    () => {
      setShown(PAGE)
      setIdx(0)
    },
  )
  const actions = () => props.actions().filter((a) => enabled(a) && !a.keyOnly)
  const keyOnly = () => props.actions().filter((a) => a.keyOnly && a.keys)

  // AI 検索が有効でなければ、「?」で内容での検索に入れない
  const aiOn = loadOn(
    () => (props.contentSearch && props.autoTag) || undefined,
    async (a) => {
      const s = await a.get()
      return s.enabled && s.installed && s.search
    },
  )

  const more = () => {
    if (shown() < q.found().length) setShown(shown() + PAGE)
  }
  const rows = createMemo<Row[]>(() => {
    const text = q.query().trim()
    if (mode() === 'command')
      return actions()
        .map((a) => ({ a, sc: commandScore(a, text) }))
        .filter((x) => x.sc > 0)
        .toSorted((x, y) => y.sc - x.sc)
        .map((x) => ({ type: 'action', a: x.a }))
    if (mode() !== 'search') return []
    const p = q.parsed()
    const fs = q.filters()
    if (!text && !fs.length)
      return [
        ...recentItems(lib(), props.recent ?? [])
          .slice(0, RECENT)
          .map((it): Row => ({ type: 'recent', it })),
        { type: 'create', q: '' },
      ]
    const out: Row[] = q.typed().map((c) => ({ type: 'filter', c }))
    if (!p.typing && !fs.length && !p.loose.length && p.terms.length) {
      const has = (s: string) => p.terms.every((t) => fold(s).includes(t))
      out.push(
        ...actions()
          .filter((a) => has(a.label) || has(a.id))
          .slice(0, 3)
          .map((a): Row => ({ type: 'action', a })),
      )
      for (const f of lib()
        .folders.filter((x) => has(x.name))
        .slice(0, 3))
        out.push({ type: 'folder', f })
    }
    const items = q.found()
    for (const f of items.slice(0, shown())) out.push({ type: 'item', ...f })
    if (!fs.length && !p.loose.length && text && shown() >= items.length) out.push({ type: 'create', q: text })
    return out
  })

  // 内容での検索。入るたびに起動を確かめ、止まっていれば起動し終えるまで待つ
  const [prepared, setPrepared] = createSignal<'preparing' | 'ready' | { error: string }>()
  createEffect(
    () => (mode() === 'prompt' && props.contentSearch) || undefined,
    (cs) => {
      if (!cs) {
        setPrepared(undefined)
        return undefined
      }
      let live = true
      setPrepared('preparing')
      cs.prepare().then(
        () => live && setPrepared('ready'),
        (e: unknown) => live && setPrepared({ error: e instanceof Error ? e.message : String(e) }),
      )
      return () => {
        live = false
      }
    },
  )
  const [settled, setSettled] = createSignal('')
  createEffect(
    () => (mode() === 'prompt' ? q.query().trim() : ''),
    (text) => {
      const t = window.setTimeout(() => setSettled(text), 250)
      return () => clearTimeout(t)
    },
  )
  const hits = loadOn(
    () => (mode() === 'prompt' && prepared() === 'ready' && settled()) || undefined,
    async (text) => (await props.contentSearch?.search(text).catch(() => undefined)) ?? [],
  )
  const hitRows = createMemo<Row[]>(() => {
    if (mode() !== 'prompt' || !settled()) return []
    return (latest(hits) ?? []).flatMap((h) => {
      const it = lib().byId.get(h.id)
      return it ? [{ type: 'hit' as const, it, at: h.at }] : []
    })
  })
  const shownRows = () => (mode() === 'prompt' ? hitRows() : rows())

  // 新しいタブを開くための検索なら、中クリックでもそのタブに開く
  const where = (o?: OpenIn): OpenIn => ({ newTab: props.into ?? o?.newTab })
  const openPage = (c: Candidate) => {
    const f = c.filter
    if (f.kind === 'ext' || f.kind === 'not') return q.commit(c)
    props.onClose()
    if (f.kind === 'tag') props.onOpenTag(f.tag, where())
    else if (f.place.folder) props.onOpenFolder(f.place.folder, where())
  }
  const run = (r: Row | undefined, by?: OpenIn) => {
    if (!r) return
    if (r.type === 'filter') return q.commit(r.c)
    props.onClose()
    const o = where(by)
    if (r.type === 'action') r.a.run(o)
    else if (r.type === 'folder') props.onOpenFolder(r.f.id, o)
    else if (r.type === 'item' || r.type === 'recent') props.onOpenItem(r.it.id, o)
    else if (r.type === 'hit') props.onOpenItem(r.it.id, { ...o, at: r.at })
    else if (r.type === 'tag') props.onOpenTag(r.tag, o)
    else props.onCreate(r.q || undefined, o)
  }

  // 先頭の「>」で操作の検索に、「?」で AI での検索に入る。日本語入力の全角の記号も同じに扱う
  const onQueryInput = (text: string, composing: boolean) => {
    const head = composing || mode() !== 'search' || q.chips().length ? undefined : fold(text.trimStart())[0]
    const to = head === '>' ? 'command' : head === '?' && peek(aiOn) ? 'prompt' : undefined
    if (to) setMode(to)
    q.setQuery(to ? text.trimStart().slice(1) : text)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return
    const sel = shownRows()[idx()]
    if (e.key === 'Backspace' && !q.query()) {
      if (mode() === 'search' && q.chips().length) q.setChips(q.chips().slice(0, -1))
      else if (mode() !== 'search') setMode('search')
      else return
      e.preventDefault()
    } else if (e.key === 'Tab') {
      const c = sel?.type === 'filter' ? sel : rows().find((r) => r.type === 'filter')
      if (mode() !== 'search' || !q.parsed().typing || c?.type !== 'filter') return
      e.preventDefault()
      q.commit(c.c)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const n = shownRows().length
      const next = Math.max(0, Math.min(n - 1, idx() + (e.key === 'ArrowDown' ? 1 : -1)))
      setIdx(next)
      if (next >= n - 5) more()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (mode() === 'search' && (e.ctrlKey || e.metaKey)) {
        if (sel?.type === 'filter') return openPage(sel.c)
        const text = q.query().trim()
        props.onClose()
        props.onCreate(text || undefined, where())
      } else run(sel)
    }
  }

  const hints = (): Hint[] => {
    if (mode() === 'command')
      return [
        ['Enter', '実行'],
        ['Backspace', '検索に戻る'],
      ]
    if (mode() === 'prompt')
      return [
        ['Enter', '開く'],
        ['Backspace', '検索に戻る'],
      ]
    const typing = q.parsed().typing
    if (typing)
      return [
        ['Enter', typing.kind === 'not' ? '除外' : '絞り込み'],
        ...(typing.kind === 'tag' || typing.kind === 'place' ? [['Ctrl Enter', 'ページを開く'] satisfies Hint] : []),
      ]
    return [
      ['Enter', '開く'],
      ['Ctrl Enter', 'ノートを作成'],
    ]
  }
  const syntax = () => (mode() === 'search' ? (peek(aiOn) ? `${SYNTAX}　? AI` : SYNTAX) : undefined)
  const results = () => {
    if (mode() === 'prompt') {
      const p = prepared()
      if (p === 'preparing')
        return (
          <div class={styles.status}>
            <Spinner size={16} />
            モデルを起動しています…
          </div>
        )
      if (typeof p === 'object') return <div class={styles.status}>{p.error}</div>
      if (!settled()) return undefined
      return <Results id={listId} lib={lib()} rows={hitRows()} selected={idx()} terms={[]} onRun={run} />
    }
    if (!rows().length && !q.query().trim() && !q.chips().length) return undefined
    const list = (
      <Results
        id={listId}
        lib={lib()}
        rows={rows()}
        selected={idx()}
        terms={mode() === 'command' ? q.parsed().terms : q.terms()}
        onRun={run}
      />
    )
    if (mode() !== 'command' || q.query().trim() || !keyOnly().length) return list
    return (
      <>
        {list}
        <KeyOnly actions={keyOnly()} />
      </>
    )
  }

  return (
    <Loading>
      <Palette
        label="検索"
        badge={mode() === 'command' ? '操作' : mode() === 'prompt' ? 'AI' : undefined}
        placeholder={
          mode() === 'command'
            ? '操作を検索'
            : mode() === 'prompt'
              ? '内容で検索（例：夕焼けの海、雨の音、会議の録音）'
              : '名前・タグ・メモ・本文で検索'
        }
        chips={q.chips().map((c) => ({ label: c.label, kind: chipKind(c) }))}
        onRemoveChip={q.removeChip}
        query={q.query()}
        listId={listId}
        activeId={shownRows().length ? optionId(listId, idx()) : undefined}
        hints={hints()}
        syntax={syntax()}
        results={results()}
        onMore={more}
        onQueryInput={onQueryInput}
        onKeyDown={onKeyDown}
        onClose={props.onClose}
      />
    </Loading>
  )
}
