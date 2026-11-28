import { For, Show, createEffect, createMemo, createSignal, createStore, flush, onSettled } from 'solid-js'
import type { TidyDecision } from '../../app/edits'
import { useEdits, useLibrary } from '../../app/services'
import { Thumb } from '../../media/Thumb/Thumb'
import { type Item, type Place, type TagCandidate, placeOf, samePlace, thumbOf } from '../../model/library'
import { useActions } from '../../shell/actions'
import { PageBar } from '../../shell/band/PageBar'
import { Button } from '../../ui/Button/Button'
import { Chip } from '../../ui/Chip/Chip'
import { SortButton } from '../../shell/band/SortButton'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { FilterChips, FilterSide, FilterToggle, NoMatch, createCollection } from '../collection/collection'
import { Detail } from './Detail'
import { enter, morph } from './motion'
import { byLabel, timeOf } from './format'
import type { TidyView } from '.'
import shared from '../collection/Collection.module.css'
import styles from './TidyPage.module.css'

type Order = 'new' | 'old' | 'name'

const SORTS: { value: Order; label: string }[] = [
  { value: 'new', label: '新しい順' },
  { value: 'old', label: '古い順' },
  { value: 'name', label: '名前順' },
]

/** 1 項目の判断の下書き。承認するまでライブラリには反映しない */
export interface Draft {
  /** manual は提案になく、手動で追加したタグ */
  tags: (TagCandidate & { manual?: boolean })[]
  /** 移動先。なければ所属を変えない */
  place?: Place
  /** place を候補から選んだときの確度 */
  placeP?: number
}

const fresh = (it: Item): Draft => {
  const s = it.suggestion
  const top = s?.places.find((x) => x.on)
  return { tags: structuredClone(s?.tags ?? []), place: top && placeOf(top), placeP: top?.p }
}

const atOf = (it: Item) => it.suggestion?.at ?? 0

/** 見えている所の上下に、この画面数分だけ行を描いておく */
const AHEAD = 1
/** 行の高さを測る前に描く行の数 */
const FIRST = 40

const px = (v: string) => Number.parseFloat(v) || 0

/** 閉じた行の提案。ライブラリが変わるたびに項目が作り直されても、同じタグの札は作り直さない */
function Proposal(props: { draft: Draft }) {
  const { lib } = useLibrary()
  return (
    <>
      <Show when={props.draft.place}>{(p) => <Chip kind="project">{lib().placeName(p()) ?? '所属なし'}</Chip>}</Show>
      <For each={props.draft.tags.filter((t) => t.on)} keyed={(t) => t.tag}>
        {(t) => <Chip kind="tag"># {t().tag}</Chip>}
      </For>
      <For each={props.draft.tags.filter((t) => !t.on && t.p !== null)} keyed={(t) => t.tag}>
        {(t) => <Chip kind="candidate"># {t().tag}</Chip>}
      </For>
    </>
  )
}

/** 分類の確認。提案を表に並べ、選んだ行だけを展開して所属とタグを決める。 */
export function TidyPage(props: { view: TidyView }) {
  const { lib } = useLibrary()
  const edits = useEdits()
  const [order, setOrder] = createSignal<Order>('new')
  const [drafts, setDrafts] = createStore<Record<string, Draft>>({})
  /** 承認・却下した項目。提案が作り直されるまでのあいだも表から外す */
  const [done, setDone] = createSignal<ReadonlySet<string>>(new Set())
  const [steps, setSteps] = createSignal<Item[]>([])
  const [sel, setSel] = createSignal(props.view.id)
  let grid: HTMLDivElement | undefined
  let moving = false
  const motion = (f: () => void, swap?: { from: string; to: string }, show = false) => {
    moving = true
    try {
      morph(
        grid,
        scroll,
        () => {
          f()
          flush()
          restore()
          if (show) reveal()
        },
        swap,
      )
    } finally {
      moving = false
    }
  }
  const select = (id: string, show = false) => motion(() => setSel(id), undefined, show)

  const waiting = createMemo(() =>
    lib()
      .pending()
      .filter((it) => !done().has(it.id)),
  )
  const c = createCollection({ kind: 'tidy', items: waiting, facets: ['kinds', 'projects', 'ages'] })
  const rows = createMemo(() => {
    const o = order()
    return waiting()
      .filter(c.match())
      .toSorted((a, b) =>
        o === 'name' ? a.name.localeCompare(b.name, 'ja') : o === 'new' ? atOf(b) - atOf(a) : atOf(a) - atOf(b),
      )
  })
  // 選んでいない項目が上に加わっても、開いている行を移さない
  const current = createMemo((prev?: Item) => {
    const r = rows()
    return r.find((it) => it.id === sel()) ?? r.find((it) => it.id === prev?.id) ?? r[0]
  })

  // 見えている所の近くの行だけを描く。行の高さはどれも同じで、展開した行だけは描いたときに測った高さを使う
  let scroll!: HTMLDivElement
  let lead: HTMLDivElement | undefined
  const [view, setView] = createSignal({ top: 0, bottom: 0 })
  const [rowH, setRowH] = createSignal(0)
  const [openH, setOpenH] = createSignal(0)
  const open = createMemo(() => {
    const it = current()
    return it ? rows().indexOf(it) : -1
  })
  const grow = () => (open() >= 0 && openH() ? openH() - rowH() : 0)
  const offset = (i: number) => i * rowH() + (open() >= 0 && i > open() ? grow() : 0)
  const indexAt = (y: number) => {
    const h = rowH()
    const k = open()
    const g = grow()
    if (k < 0 || y < (k + 1) * h) return Math.floor(y / h)
    if (y < (k + 1) * h + g) return k
    return Math.floor((y - g) / h)
  }
  const range = createMemo(
    () => {
      const n = rows().length
      if (!rowH()) return [0, Math.min(n, FIRST)] as const
      const { top, bottom } = view()
      const a = Math.max(0, Math.min(n, indexAt(top)))
      return [a, Math.max(a, Math.min(n, indexAt(bottom) + 1))] as const
    },
    { equals: (x, y) => x[0] === y[0] && x[1] === y[1] },
  )
  const shown = createMemo(() => rows().slice(range()[0], range()[1]))
  // 見えている所の先頭の行を覚えておき、上の行が増減したり開く行が変わったりしても同じ位置に見せる。
  // 描いていない行の分は余白の高さで変わるため、ブラウザのスクロール位置の補正では保てない
  let anchor: { id: string; i: number; d: number } | undefined
  const topOf = (l: HTMLElement) => scroll.getBoundingClientRect().top - l.getBoundingClientRect().top
  const restore = () => {
    const k = anchor
    const l = lead
    if (!k || !l?.isConnected) return
    const r = rows()
    const at = r.findIndex((it) => it.id === k.id)
    const i = at >= 0 ? at : Math.min(k.i, r.length - 1)
    if (i < 0) return
    scroll.scrollTop += offset(i) - k.d - topOf(l)
  }
  createEffect(
    () => [rows(), open(), grow(), rowH()],
    () => restore(),
  )
  // 開いた行を見えている所に収める。行は高さを変えながら動いている途中なので、DOM ではなく表の上の位置で測る
  const reveal = () => {
    const l = lead
    const i = open()
    if (!l?.isConnected || i < 0 || !rowH()) return
    const top = topOf(l)
    const a = offset(i)
    const b = a + (openH() || rowH())
    const h = scroll.clientHeight
    const by = a < top ? a - top : b > top + h ? Math.min(b - top - h, a - top) : 0
    if (by) scroll.scrollTop += by
  }
  // 高さを変えながら動いている行は測らない
  const still = (el: HTMLElement | null | undefined) => (el && !el.getAnimations().length ? el : undefined)
  const update = () => {
    const l = lead
    if (!l?.isConnected) return
    const row = still(grid?.querySelector<HTMLElement>(':scope > [data-row][aria-selected="false"]'))
    if (row) setRowH(row.offsetHeight)
    const detail = still(grid?.querySelector<HTMLElement>(':scope > [data-row][aria-selected="true"]'))
    if (detail) {
      const css = getComputedStyle(detail)
      setOpenH(detail.offsetHeight + px(css.marginTop) + px(css.marginBottom))
    }
    const top = topOf(l)
    const r = rows()
    const i = rowH() && top > 0 ? Math.min(r.length - 1, indexAt(top)) : -1
    const it = r[i]
    anchor = it && { id: it.id, i, d: offset(i) - top }
    const h = scroll.clientHeight
    setView({ top: top - h * AHEAD, bottom: top + h * (1 + AHEAD) })
  }

  // 開いているあいだに提案が届いた項目の行を広げて出す。承認や元に戻すときの出入りは motion で動かす
  let known: ReadonlySet<string> | undefined
  createEffect(
    () => waiting().map((it) => it.id),
    (ids) => {
      const prev = known
      known = new Set(ids)
      if (!prev || moving) return
      restore()
      enter(
        grid,
        scroll,
        ids.filter((id) => !prev.has(id)),
      )
    },
  )
  onSettled(() => {
    // ResizeObserver の中で描き直すと、そのフレームで測り切れずにエラーになるので、次のフレームに回す
    let frame = 0
    const ro = new ResizeObserver(() => {
      frame ||= requestAnimationFrame(() => {
        frame = 0
        update()
      })
    })
    ro.observe(scroll)
    if (scroll.firstElementChild) ro.observe(scroll.firstElementChild)
    scroll.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      ro.disconnect()
      cancelAnimationFrame(frame)
      scroll.removeEventListener('scroll', update)
    }
  })

  // 書き換えていない項目の下書き。読むたびに作り直すと、タグの行が描き直される。
  // ライブラリが変わると項目も提案も作り直されるので、提案の中身が同じあいだは同じ下書きを使う。
  // 提案の時刻は作り直しても前の時刻を引き継ぐため、中身で見分ける
  const initial = new Map<string, { key: string; draft: Draft }>()
  const draftOf = (it: Item) => {
    const d = drafts[it.id]
    if (d) return d
    const s = it.suggestion
    const key = JSON.stringify([s?.tags, s?.places])
    const had = initial.get(it.id)
    if (had?.key === key) return had.draft
    const draft = fresh(it)
    initial.set(it.id, { key, draft })
    return draft
  }
  // 画面に出している下書きから書き換える
  const edit = (it: Item, f: (d: Draft) => void) => {
    const shown = draftOf(it)
    setDrafts((s) => {
      const d = (s[it.id] ??= structuredClone(shown))
      f(d)
    })
  }
  const chosen = (d: Draft) => d.tags.filter((t) => t.on).map((t) => t.tag)
  const changes = (it: Item) => {
    const d = draftOf(it)
    return chosen(d).length > 0 || (!!d.place && !samePlace(d.place, placeOf(it)))
  }

  const finish = (it: Item, d: TidyDecision) => {
    const r = rows()
    const i = r.indexOf(it)
    const next = (r[i + 1] ?? r[i - 1])?.id
    motion(
      () => {
        setSel(next)
        setSteps([...steps(), it])
        setDone(new Set([...done(), it.id]))
        edits.approveTags(it.id, d)
      },
      next ? { from: it.id, to: next } : undefined,
    )
  }
  const approve = (it: Item) => {
    if (!changes(it)) return
    const d = draftOf(it)
    finish(it, {
      tags: chosen(d),
      rejected: d.tags.filter((t) => !t.on && !t.manual).map((t) => t.tag),
      place: d.place,
    })
  }
  const reject = (it: Item) =>
    finish(it, {
      tags: [],
      rejected: draftOf(it)
        .tags.filter((t) => !t.manual)
        .map((t) => t.tag),
    })
  const undo = () => {
    const before = steps().at(-1)
    if (!before) return
    const open = current()?.id
    motion(
      () => {
        setSteps(steps().slice(0, -1))
        setDone(new Set([...done()].filter((id) => id !== before.id)))
        setSel(before.id)
        edits.undoTags(before)
      },
      open ? { from: open, to: before.id } : undefined,
    )
  }
  const move = (by: number) => {
    const r = rows()
    const cur = current()
    const next = r[Math.max(0, Math.min(r.length - 1, (cur ? r.indexOf(cur) : -1) + by))]
    if (next && next !== cur) select(next.id, true)
  }

  const on = (f: (it: Item) => void) => () => {
    const it = current()
    if (it) f(it)
  }
  useActions(() => [
    {
      id: 'approve',
      label: '承認',
      keys: 'Enter',
      enabled: () => {
        const it = current()
        return !!it && changes(it)
      },
      run: on(approve),
    },
    { id: 'reject', label: '却下', keys: 'Delete', enabled: () => !!current(), run: on(reject) },
    { id: 'undo', label: '直前の判断を元に戻す', keys: 'Ctrl Z', enabled: () => steps().length > 0, run: undo },
    { id: 'next', label: '次の提案を選択', keys: '↓', run: () => move(1) },
    { id: 'prev', label: '前の提案を選択', keys: '↑', run: () => move(-1) },
  ])

  return (
    <div class={shared.root}>
      <PageBar meta={`未確認 ${waiting().length} 件`}>
        <SortButton options={SORTS} value={order()} onChange={setOrder} />
        <FilterToggle c={c} />
      </PageBar>
      <div ref={scroll} class={shared.main}>
        <div class={styles.content}>
          <FilterChips c={c} shown={waiting().filter(c.match()).length} total={waiting().length} />
          <Show
            when={waiting().length}
            fallback={
              <Show
                when={steps().length}
                fallback={<EmptyState class={shared.empty} icon="tag" text="確認待ちの項目はありません" />}
              >
                <EmptyState
                  class={`${shared.empty} ${styles.done}`}
                  icon="check"
                  text="すべての確認が完了しました"
                  action={
                    <Button icon="undo" onClick={undo}>
                      直前の判断を元に戻す
                    </Button>
                  }
                />
              </Show>
            }
          >
            <Show when={rows().length} fallback={<NoMatch c={c} />}>
              <div ref={grid} role="grid" aria-label="分類の提案" aria-rowcount={rows().length + 1} class={styles.grid}>
                <div role="row" aria-rowindex={1} class={[styles.row, styles.head]}>
                  <span role="columnheader">項目</span>
                  <span role="columnheader">提案</span>
                  <span role="columnheader">提案元</span>
                  <span role="columnheader">時刻</span>
                </div>
                <div
                  ref={lead}
                  aria-hidden="true"
                  class={styles.spacer}
                  style={{ height: `${offset(range()[0])}px` }}
                />
                {/* ライブラリが変わると項目は作り直されるので、行は項目の ID で使い回し、サムネイルを読み込み直さない */}
                <For each={shown()} keyed={(it) => it.id}>
                  {(it, i) => (
                    <Show
                      when={it().id === current()?.id}
                      fallback={
                        <div
                          role="row"
                          tabindex="-1"
                          aria-selected="false"
                          aria-rowindex={range()[0] + i() + 2}
                          data-row={it().id}
                          class={styles.row}
                          onClick={() => select(it().id)}
                          onKeyDown={(e) => {
                            if (e.key !== ' ') return
                            e.preventDefault()
                            select(it().id)
                          }}
                        >
                          <div role="gridcell" class={styles.item}>
                            <span class={styles.thumb}>
                              <Thumb {...thumbOf(it(), 'S')} />
                            </span>
                            <span class={styles.name}>{it().name}</span>
                          </div>
                          <div role="gridcell" class={styles.chips}>
                            <Proposal draft={draftOf(it())} />
                          </div>
                          <span role="gridcell" class={styles.meta}>
                            {byLabel(it().suggestion?.by ?? 'ai')}
                          </span>
                          <span role="gridcell" class={styles.meta}>
                            {timeOf(lib().today, atOf(it()))}
                          </span>
                        </div>
                      }
                    >
                      <Detail
                        item={it()}
                        index={range()[0] + i() + 2}
                        draft={draftOf(it())}
                        canApprove={changes(it())}
                        onEdit={(f) => edit(it(), f)}
                        onApprove={() => approve(it())}
                        onReject={() => reject(it())}
                      />
                    </Show>
                  )}
                </For>
                <div
                  aria-hidden="true"
                  class={styles.spacer}
                  style={{ height: `${offset(rows().length) - offset(range()[1])}px` }}
                />
              </div>
            </Show>
          </Show>
        </div>
      </div>
      <FilterSide c={c} />
    </div>
  )
}
