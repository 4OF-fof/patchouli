import { For, Show, createEffect, createMemo, createSignal } from 'solid-js'
import { useEdits, useLibrary } from '../../app/services'
import { Thumb } from '../../media/Thumb/Thumb'
import { coverOrder, coverTile, hasTag, newestMoved, relDay, tagsUsed } from '../../model/library'
import { PageBar } from '../../shell/band/PageBar'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { middleClick } from '../../shell/tabs/newTab'
import { Button } from '../../ui/Button/Button'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { Popover } from '../../ui/Popover/Popover'
import { type Info, createInfo } from '../collection/info'
import { LETTERS, PINNED, letterOf } from './kana'
import { NamePopover } from './NamePopover'
import shared from '../collection/Collection.module.css'
import styles from './TagsPage.module.css'

interface Row {
  tag: string
  depth: number
  count: number
}

/** 段を並べる列の数の上限。 */
const MAX_COLUMNS = 4

const byName = (a: string, b: string) => a.localeCompare(b, 'ja')

/** タグ一覧。ピン留めしたタグを先頭に置き、名前の先頭の文字で段に分けて中央に並べる。サブタグは親の下に字下げして並べる。 */
export function TagsPage() {
  const page = usePage()
  const { lib, pinnedTags } = useLibrary()
  const edits = useEdits()
  const overlay = useOverlay()
  const info = createInfo()
  const [creating, setCreating] = createSignal<HTMLElement>()
  const [merging, setMerging] = createSignal<{ from: string; anchor: HTMLElement }>()
  let scroll!: HTMLDivElement

  // 項目に付いているタグと、説明だけがあるタグ
  const tags = createMemo(() => [...new Set([...tagsUsed(lib()), ...lib().tagCovers.keys()])].toSorted(byName))
  const count = (t: string) => lib().items.filter((i) => hasTag(i, t)).length
  const sections = createMemo(() => {
    const all = tags()
    const rows = new Map<string, Row[]>()
    const pins = pinnedTags()
    if (pins.length)
      rows.set(
        PINNED,
        pins.map((t) => ({ tag: t, depth: 0, count: count(t) })),
      )
    for (const top of all.filter((t) => !t.includes('/'))) {
      const letter = letterOf(top)
      const list = rows.get(letter) ?? []
      rows.set(letter, list)
      list.push({ tag: top, depth: 0, count: count(top) })
      for (const sub of all.filter((t) => t.startsWith(top + '/')))
        list.push({ tag: sub, depth: sub.split('/').length - 1, count: count(sub) })
    }
    return LETTERS.flatMap((letter) => {
      const list = rows.get(letter)
      return list ? [{ letter, rows: list }] : []
    })
  })
  const tops = () => tags().filter((t) => !t.includes('/')).length
  // 入る列の数は、列の幅（--col）と間から測る
  const [area, setArea] = createSignal<HTMLElement>()
  const [fit, setFit] = createSignal(MAX_COLUMNS)
  createEffect(area, (el) => {
    if (!el) return undefined
    const measure = () => {
      const s = getComputedStyle(el)
      const inner = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
      const col = parseFloat(s.getPropertyValue('--col'))
      const gap = parseFloat(s.columnGap) || 0
      setFit(Math.max(1, Math.min(MAX_COLUMNS, Math.floor((inner + gap) / (col + gap)))))
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  })
  // 見出しの分も行 2 つ分の高さとして数える
  const columns = createMemo(() => balance(sections(), (s) => s.rows.length + 2, fit()))

  const open = (tag: string, newTab = false) => {
    info.close()
    page.open({ s: 'tag', tag }, { newTab })
  }
  const jump = (l: string) =>
    scroll.querySelector(`[data-letter="${l}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  const openMenu = (e: MouseEvent, tag: string, anchor: HTMLElement) => {
    e.preventDefault()
    info.close()
    overlay.menu({
      label: `タグ「${tag}」`,
      at: { x: e.clientX, y: e.clientY },
      items: [
        { label: '新しいタブで開く', icon: 'newTab', onSelect: () => open(tag, true) },
        {
          label: 'サイドバーにピン留め',
          icon: 'pin',
          checked: pinnedTags().includes(tag),
          onSelect: () => edits.toggleTagPin(tag),
        },
        'separator',
        {
          label: '別のタグに統合',
          icon: 'merge',
          disabled: tags().length < 2,
          onSelect: () => setMerging({ from: tag, anchor }),
        },
      ],
    })
  }

  return (
    <div class={shared.root}>
      <PageBar meta={`${tops()} 件`}>
        <Button variant="quiet" icon="plus" onClick={(e) => setCreating(e.currentTarget)}>
          タグを作成
        </Button>
      </PageBar>
      <div ref={scroll} class={shared.main}>
        <Show
          when={tags().length}
          fallback={<EmptyState class={styles.empty} icon="hash" text="タグはまだありません" />}
        >
          <div class={styles.top}>
            <nav class={styles.index} aria-label="索引">
              <For each={sections()}>
                {(s) => (
                  <button type="button" class={styles.letter} onClick={() => jump(s.letter)}>
                    {s.letter}
                  </button>
                )}
              </For>
            </nav>
          </div>
          <div ref={setArea} class={styles.columns}>
            <For each={columns()}>
              {(column) => (
                <div class={styles.column}>
                  <For each={column}>
                    {(s) => (
                      <section class={styles.section} data-letter={s.letter} aria-label={s.letter}>
                        <h2 class={styles.heading}>{s.letter}</h2>
                        <ul class={styles.list}>
                          <For each={s.rows}>
                            {(r) => (
                              <li class={styles.row} style={{ '--depth': r.depth }} data-sub={r.depth > 0 || undefined}>
                                <button
                                  type="button"
                                  class={styles.tag}
                                  onClick={() => open(r.tag)}
                                  {...middleClick(() => open(r.tag))}
                                  onContextMenu={(e) => openMenu(e, r.tag, e.currentTarget)}
                                  onPointerEnter={(e) => info.enter({ id: r.tag, anchor: e.currentTarget })}
                                  onPointerLeave={(e) => info.exit(r.tag, e.currentTarget)}
                                >
                                  {r.depth ? r.tag.slice(r.tag.lastIndexOf('/') + 1) : `# ${r.tag}`}
                                </button>
                                <span class={styles.leader} aria-hidden="true" />
                                <span class={styles.count}>{r.count}</span>
                              </li>
                            )}
                          </For>
                        </ul>
                      </section>
                    )}
                  </For>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
      <TagPeek info={info} onOpen={open} />
      <NamePopover
        open={!!creating()}
        onClose={() => setCreating(undefined)}
        anchor={creating()}
        label="タグを作成"
        placeholder="タグの名前を入力（Enter）"
        onPick={(name) => {
          setCreating(undefined)
          open(name)
        }}
      />
      <NamePopover
        open={!!merging()}
        onClose={() => setMerging(undefined)}
        anchor={merging()?.anchor}
        label={`「${merging()?.from ?? ''}」の統合先`}
        placeholder="統合先のタグを検索"
        tags={tags().filter((t) => t !== merging()?.from)}
        onPick={(to) => {
          const from = merging()?.from
          setMerging(undefined)
          if (from) edits.requestRenameTag(from, to)
        }}
      />
    </div>
  )
}

/** タグに重ねる、サムネイルと説明。 */
function TagPeek(props: { info: Info; onOpen: (tag: string, newTab?: boolean) => void }) {
  const { lib } = useLibrary()
  const tag = () => props.info.target()?.id
  const items = () => {
    const t = tag()
    return t ? lib().items.filter((i) => hasTag(i, t)) : []
  }
  const faces = () => items().toSorted(coverOrder(lib())).slice(0, 6).map(coverTile)
  const desc = () =>
    lib()
      .tagCovers.get(tag() ?? '')
      ?.find((c) => c.type === 'desc')?.text
  const touched = () => {
    if (!items().length) return ''
    const d = newestMoved(items())
    return d <= 1 ? `・${relDay(lib(), d)}更新` : `・${relDay(lib(), d)}に更新`
  }
  return (
    <Popover
      open={!!tag()}
      onClose={props.info.close}
      anchor={props.info.target()?.anchor}
      side="right"
      align="start"
      gap={8}
      mode="manual"
      role="dialog"
      aria-label={`タグ「${tag() ?? ''}」の情報`}
      class={styles.peek}
      onPointerEnter={() => props.info.stay()}
      onPointerLeave={(e) => props.info.leave(e.currentTarget)}
      onPointerDown={() => props.info.hold()}
    >
      <Show when={faces().length}>
        <div class={styles.faces} aria-hidden="true">
          <For each={faces()}>{(f) => <Thumb {...f} menu={false} />}</For>
        </div>
      </Show>
      <Show when={desc()}>{(d) => <p class={styles.desc}>{d()}</p>}</Show>
      <div class={styles.foot}>
        <span class={styles.grow}>
          {items().length} 件{touched()}
        </span>
        <button type="button" class={styles.link} onClick={() => props.onOpen(tag()!, true)}>
          新しいタブで開く
        </button>
      </div>
    </Popover>
  )
}

/** 並びを保ったまま、xs を k 列以下に分ける。いちばん高い列ができるだけ低くなるところで切る。 */
function balance<T>(xs: T[], weight: (x: T) => number, k: number): T[][] {
  const n = xs.length
  const cols = Math.min(k, n)
  if (cols <= 1) return [xs]
  const sum = [0]
  for (const x of xs) sum.push(sum[sum.length - 1] + weight(x))
  const span = (from: number, to: number) => sum[to] - sum[from]
  // tallest[j][i] は、先頭の i 個を j 列に分けたときの、いちばん高い列。cut は最後の列の始まり
  const tallest = Array.from({ length: cols + 1 }, () => Array<number>(n + 1).fill(Infinity))
  const cut = Array.from({ length: cols + 1 }, () => Array<number>(n + 1).fill(0))
  tallest[0][0] = 0
  for (let j = 1; j <= cols; j++)
    for (let i = j; i <= n; i++)
      for (let p = j - 1; p < i; p++) {
        const h = Math.max(tallest[j - 1][p], span(p, i))
        if (h < tallest[j][i]) {
          tallest[j][i] = h
          cut[j][i] = p
        }
      }
  const out: T[][] = []
  let to = n
  for (let j = cols; j > 0; j--) {
    const from = cut[j][to]
    out.unshift(xs.slice(from, to))
    to = from
  }
  return out
}
