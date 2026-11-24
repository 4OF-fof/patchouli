import { Show, createEffect, createMemo, createSignal } from 'solid-js'
import { useEdits, useLibrary, useNav } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type Item, hasTag, tagsUsed } from '../../model/library'
import { useActions } from '../../shell/actions'
import { PageBar } from '../../shell/band/PageBar'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { Button } from '../../ui/Button/Button'
import { IconButton } from '../../ui/Button/IconButton'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { ariaBool } from '../../ui/aria'
import {
  FilterChips,
  FilterSide,
  FilterToggle,
  NoMatch,
  PinnedGrids,
  ViewTools,
  createCollection,
  focusedIn,
  splitPinned,
} from '../collection/collection'
import { InfoPopover } from '../collection/InfoPopover'
import { createInfo } from '../collection/info'
import { Tabs } from '../collection/Tabs'
import { NameField } from '../item/fields'
import type { TagView } from '.'
import shared from '../collection/Collection.module.css'
import head from '../collection/Head.module.css'
import styles from './TagPage.module.css'

/** 「すべて」のタブ。ほかのタブの値はサブタグの名前 */
const ALL = ''

const cleanTag = (s: string) => s.replace(/^#\s*/, '').trim()

/** タグ。見出しと説明の下にサブタグのタブを置き、付いている項目を並べる。 */
export function TagPage(props: { view: TagView }) {
  const page = usePage()
  const { lib, pinnedTags } = useLibrary()
  const nav = useNav()
  const edits = useEdits()
  const overlay = useOverlay()
  const tag = () => props.view.tag
  const all = createMemo(() => lib().items.filter((i) => hasTag(i, tag())))
  const c = createCollection({ kind: 'tag', items: all, facets: ['kinds', 'projects', 'ages'] })
  const [shown, setShown] = createSignal(ALL)
  const [editing, setEditing] = createSignal(false)

  let scroll!: HTMLDivElement
  let title: HTMLInputElement | undefined

  const kids = createMemo(() => {
    const prefix = tag() + '/'
    return [...tagsUsed(lib())]
      .filter((t) => t.startsWith(prefix) && !t.slice(prefix.length).includes('/'))
      .map((t) => ({ tag: t, n: all().filter((i) => hasTag(i, t)).length }))
      .toSorted((a, b) => b.n - a.n || a.tag.localeCompare(b.tag, 'ja'))
  })
  // 名前を変えたときなど、選んだサブタグがなくなったら「すべて」に戻す
  createEffect(kids, (k) => {
    if (shown() !== ALL && !k.some((x) => x.tag === shown())) setShown(ALL)
  })
  const tabs = () => [
    { key: ALL, label: 'すべて', count: all().length },
    ...kids().map((k) => ({ key: k.tag, label: k.tag.slice(tag().length + 1), count: k.n })),
  ]
  const items = createMemo(() => {
    const s = shown()
    return c.arrange(s === ALL ? all() : all().filter((i) => hasTag(i, s)))
  })
  const split = createMemo(() => splitPinned(items(), lib().pins))
  const order = createMemo(() => [...split().pinned, ...split().rest].map((it) => it.id))
  const meta = () => `${c.narrowed() ? `${all().filter(c.match()).length} / ${all().length}` : all().length} 件`

  const desc = () => {
    const d = lib()
      .tagCovers.get(tag())
      ?.find((x) => x.type === 'desc')
    return d?.text ?? ''
  }
  const setDesc = (text: string) => {
    const t = text.trim()
    if (t === desc()) return
    const d = lib()
      .tagCovers.get(tag())
      ?.find((x) => x.type === 'desc')
    if (t) edits.saveTagCover(tag(), [{ id: d?.id ?? 'desc', type: 'desc', text: t }])
    else edits.deleteTagCover(tag())
  }

  const rename = () => {
    title?.focus()
    title?.select()
  }
  // 統合を聞かれて取りやめたときは、欄を今の名前に戻す
  createEffect(edits.merging, (m) => {
    if (!m && title && title.ownerDocument.activeElement !== title) title.value = tag()
  })
  const pinned = () => pinnedTags().includes(tag())
  const openMenu = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    overlay.menu({
      label: 'その他',
      anchor: e.currentTarget,
      items: [
        { label: 'サイドバーにピン留め', icon: 'pin', checked: pinned(), onSelect: () => edits.toggleTagPin(tag()) },
        { label: '名前を変更', icon: 'rename', keys: 'F2', onSelect: rename },
      ],
    })

  const open = (it: Item) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v)
  }
  const info = createInfo()
  useActions(() => [
    { id: 'info', label: '情報を表示 / 非表示', keys: 'I', run: () => info.toggle(focusedIn(scroll)) },
    { id: 'rename', label: '名前を変更', keys: 'F2', run: rename },
    { id: 'edit', label: 'タグを編集', run: () => setEditing(!editing()) },
  ])

  return (
    <div class={shared.root}>
      <PageBar meta={meta()}>
        <Button
          size="sm"
          variant="quiet"
          icon="rename"
          aria-pressed={ariaBool(editing())}
          onClick={() => setEditing(!editing())}
        >
          {editing() ? '編集を完了' : 'タグを編集'}
        </Button>
        <ViewTools c={c} />
        <FilterToggle c={c} />
        <IconButton icon="more" label="その他" aria-haspopup="menu" onClick={openMenu} />
      </PageBar>
      <div ref={scroll} class={shared.main}>
        <header class={head.head}>
          <h1 class={head.title}>
            <span class={styles.hash} aria-hidden="true">
              #
            </span>
            <NameField
              class={head.name}
              value={tag()}
              clean={cleanTag}
              onChange={(to) => edits.requestRenameTag(tag(), to)}
              ref={(el) => (title = el)}
            />
          </h1>
          <Show when={editing()} fallback={<Show when={desc()}>{(t) => <p class={head.desc}>{t()}</p>}</Show>}>
            <textarea
              class={head.descEdit}
              aria-label="説明"
              placeholder="説明を入力"
              rows={2}
              value={desc()}
              onChange={(e) => setDesc(e.currentTarget.value)}
            />
          </Show>
          <Show when={kids().length}>
            <Tabs class={head.tabs} label="サブタグ" tabs={tabs()} value={shown()} onChange={setShown} />
          </Show>
        </header>
        <SelectArea class={shared.content} order={order}>
          <FilterChips c={c} />
          <Show
            when={all().length}
            fallback={<EmptyState class={shared.empty} icon="hash" text="このタグが付いた項目はありません" />}
          >
            <Show when={items().length} fallback={<NoMatch c={c} />}>
              <PinnedGrids
                c={c}
                pinned={split().pinned}
                rest={split().rest}
                scroll={() => scroll}
                info={info}
                onOpen={open}
              />
            </Show>
          </Show>
        </SelectArea>
      </div>
      <FilterSide c={c} />
      <InfoPopover info={info} scope={() => scroll} onOpen={open} />
    </div>
  )
}
