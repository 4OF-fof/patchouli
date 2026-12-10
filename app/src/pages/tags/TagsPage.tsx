import { For, Show, createMemo, createSignal } from 'solid-js'
import { useEdits, useLibrary, usePins } from '../../app/services'
import { tagsUsed } from '../../model/library'
import { PageBar } from '@patchouli/frame'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { type OpenIn, middleClick } from '../../shell/tabs/newTab'
import { Button, EmptyState, NameDialog, useSize } from '@patchouli/ui'
import { Presence } from '@patchouli/motion'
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
  const { lib } = useLibrary()
  const pins = usePins()
  const edits = useEdits()
  const overlay = useOverlay()
  const [creating, setCreating] = createSignal(false)
  const [merging, setMerging] = createSignal<{ from: string; anchor: HTMLElement }>()
  let scroll!: HTMLDivElement

  // 項目に付いているタグと、説明だけがあるタグ
  const tags = createMemo(() => [...new Set([...tagsUsed(lib()), ...lib().tagCovers.keys()])].toSorted(byName))
  const counts = createMemo(() => {
    const map = new Map<string, number>()
    const seen = new Set<string>()
    for (const it of lib().items) {
      if (!it.tags.length) continue
      seen.clear()
      for (const t of it.tags) {
        let i = t.length
        while (i > 0) {
          const p = t.slice(0, i)
          if (seen.has(p)) break
          seen.add(p)
          map.set(p, (map.get(p) ?? 0) + 1)
          i = t.lastIndexOf('/', i - 1)
        }
      }
    }
    return map
  })
  const count = (t: string) => counts().get(t) ?? 0
  const sections = createMemo(() => {
    const all = tags()
    const rows = new Map<string, Row[]>()
    // そのタグだけを出すピンがあるもの。ピンの順に並べる
    const pinned = [
      ...new Set(pins.list().flatMap((p) => (p.views.length === 1 && p.views[0]?.s === 'tag' ? [p.views[0].tag] : []))),
    ]
    if (pinned.length)
      rows.set(
        PINNED,
        pinned.map((t) => ({ tag: t, depth: 0, count: count(t) })),
      )
    const topsList: string[] = []
    const subsByTop = new Map<string, string[]>()
    for (const t of all) {
      const slash = t.indexOf('/')
      if (slash < 0) topsList.push(t)
      else {
        const top = t.slice(0, slash)
        const list = subsByTop.get(top)
        if (list) list.push(t)
        else subsByTop.set(top, [t])
      }
    }
    for (const top of topsList) {
      const letter = letterOf(top)
      const list = rows.get(letter) ?? []
      rows.set(letter, list)
      list.push({ tag: top, depth: 0, count: count(top) })
      for (const sub of subsByTop.get(top) ?? [])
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
  const areaSize = useSize(area)
  const fit = createMemo(() => {
    const el = area()
    const inner = areaSize()?.w
    if (!el || inner === undefined) return MAX_COLUMNS
    const s = getComputedStyle(el)
    const col = parseFloat(s.getPropertyValue('--col'))
    const gap = parseFloat(s.columnGap) || 0
    return Math.max(1, Math.min(MAX_COLUMNS, Math.floor((inner + gap) / (col + gap))))
  })
  // 見出しの分も行 2 つ分の高さとして数える
  const columns = createMemo(() => balance(sections(), (s) => s.rows.length + 2, fit()))

  const open = (tag: string, o?: OpenIn) => page.open({ s: 'tag', tag }, o)
  const jump = (l: string) =>
    scroll.querySelector(`[data-letter="${l}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  const openMenu = (e: MouseEvent, tag: string, anchor: HTMLElement) => {
    e.preventDefault()
    overlay.menu({
      label: `タグ「${tag}」`,
      at: { x: e.clientX, y: e.clientY },
      items: [
        { label: '開く', icon: 'newTab', onSelect: () => open(tag, { newTab: true }) },
        {
          label: 'サイドバーにピン留め',
          icon: 'pin',
          onSelect: () => pins.add({ s: 'tag', tag }),
        },
        'separator',
        {
          label: '別のタグに統合',
          icon: 'merge',
          disabled: tags().length < 2,
          onSelect: () => setMerging({ from: tag, anchor }),
        },
        {
          label: 'タグを削除',
          icon: 'trash',
          danger: true,
          disabled: count(tag) === 0,
          onSelect: () => void remove(tag),
        },
      ],
    })
  }
  const remove = async (tag: string) => {
    const ok = await overlay.confirm({
      title: `タグ「${tag}」を削除しますか？`,
      description: `タグとサブタグを、付いているすべての項目（${count(tag)} 件）から削除します。この操作は元に戻せません。`,
      confirmLabel: '削除',
      danger: true,
    })
    if (ok) edits.removeTag(tag)
  }

  return (
    <div class={shared.root}>
      <PageBar meta={`${tops()} 件`}>
        <Button variant="quiet" icon="plus" onClick={() => setCreating(true)}>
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
              <For each={sections()} keyed={(s) => s.letter}>
                {(s) => (
                  <button type="button" class={styles.letter} onClick={() => jump(s().letter)}>
                    {s().letter}
                  </button>
                )}
              </For>
            </nav>
          </div>
          <div ref={setArea} class={styles.columns}>
            <For each={columns()} keyed={false}>
              {(column) => (
                <div class={styles.column}>
                  <For each={column()} keyed={(s) => s.letter}>
                    {(s) => (
                      <section class={styles.section} data-letter={s().letter} aria-label={s().letter}>
                        <h2 class={styles.heading}>{s().letter}</h2>
                        <ul class={styles.list}>
                          <For each={s().rows} keyed={(r) => r.tag}>
                            {(r) => (
                              <li
                                class={styles.row}
                                style={{ '--depth': r().depth }}
                                data-sub={r().depth > 0 || undefined}
                              >
                                <button
                                  type="button"
                                  class={styles.tag}
                                  onClick={() => open(r().tag)}
                                  {...middleClick((o) => open(r().tag, o))}
                                  onContextMenu={(e) => openMenu(e, r().tag, e.currentTarget)}
                                >
                                  {r().depth ? r().tag.slice(r().tag.lastIndexOf('/') + 1) : `# ${r().tag}`}
                                </button>
                                <span class={styles.leader} aria-hidden="true" />
                                <span class={styles.count}>{r().count}</span>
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
      <Presence when={creating()}>
        {() => (
          <NameDialog
            open
            name=""
            create="タグを作成"
            placeholder="タグ名"
            onConfirm={(name) => {
              const tag = name.replace(/^#\s*/, '')
              if (tag) open(tag)
            }}
            onClose={() => setCreating(false)}
          />
        )}
      </Presence>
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
