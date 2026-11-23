import { For, Show, createMemo, createSignal } from 'solid-js'
import { useEdits, useLibrary } from '../../app/services'
import { Thumb } from '../../components/media/Thumb/Thumb'
import { coverOrder, coverTile, hasTag, newestMoved, relDay, tagsUsed } from '../../model/library'
import { PageBar } from '../../shell/band/PageBar'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { middleClick } from '../../shell/tabs/newTab'
import { Button } from '../../ui/Button/Button'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { Icon } from '../../ui/Icon/Icon'
import { Popover } from '../../ui/Popover/Popover'
import { type Info, createInfo } from '../collection/info'
import { LETTERS, type Letter, letterOf } from './kana'
import { NamePopover } from './NamePopover'
import shared from '../collection/Collection.module.css'
import styles from './TagsPage.module.css'

interface Row {
  tag: string
  depth: number
  count: number
}

const byName = (a: string, b: string) => a.localeCompare(b, 'ja')

/** タグ一覧。名前の先頭の文字で五十音の段に分け、サブタグは親の下に字下げして並べる。 */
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
    const rows = new Map<Letter, Row[]>()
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
  const has = (l: Letter) => sections().some((s) => s.letter === l)
  const letters = () => LETTERS.filter((l) => l !== 'その他' || has(l))
  const tops = () => tags().filter((t) => !t.includes('/')).length

  const open = (tag: string, newTab = false) => {
    info.close()
    page.open({ s: 'tag', tag }, { newTab })
  }
  const jump = (l: Letter) =>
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
        <Button size="sm" variant="quiet" icon="plus" onClick={(e) => setCreating(e.currentTarget)}>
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
              <For each={letters()}>
                {(l) => (
                  <button type="button" class={styles.letter} disabled={!has(l)} onClick={() => jump(l)}>
                    {l}
                  </button>
                )}
              </For>
            </nav>
            <Show when={pinnedTags().length}>
              <div class={styles.pinned}>
                <Icon name="pin" size={13} />
                ピン留め：
                <For each={pinnedTags()}>
                  {(t, i) => (
                    <>
                      <Show when={i() > 0}>・</Show>
                      <button type="button" class={styles.pin} onClick={() => open(t)} {...middleClick(() => open(t))}>
                        {t}
                      </button>
                    </>
                  )}
                </For>
              </div>
            </Show>
          </div>
          <div class={styles.columns}>
            <For each={sections()}>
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
