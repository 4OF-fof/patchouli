import { Show, createEffect, createMemo } from 'solid-js'
import { useEdits, useLibrary, useNav, usePins } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type Condition, type FolderName, narrowing, pruned } from '../../model/condition'
import type { Item } from '../../model/library'
import type { SmartFolder } from '../../model/smartFolder'
import { useActions } from '../../shell/actions'
import { PageBar } from '@patchouli/frame'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import type { OpenIn } from '../../shell/tabs/newTab'
import { Button, EmptyState, Icon, IconButton, useShown } from '@patchouli/ui'
import {
  FilterSide,
  FilterToggle,
  ItemSort,
  PinnedGrids,
  ViewTools,
  createCollection,
  splitPinned,
} from '../collection/collection'
import { ConditionChips } from '../collection/ConditionChips'
import { chipsOf, isChipGroup } from '../collection/filter'
import { NameField } from '../item/fields'
import { useRemoveSmartFolder } from './remove'
import type { SmartView } from '.'
import shared from '../collection/Collection.module.css'
import head from '../collection/Head.module.css'
import styles from './SmartPage.module.css'

/** スマートフォルダ。条件に一致する項目を、グループに分けずに並べる。 */
export function SmartPage(props: { view: SmartView }) {
  const { smartFolders } = useLibrary()
  const folder = () => smartFolders().find((f) => f.id === props.view.id)
  return <Show when={folder()}>{(f) => <Body folder={f()} editing={!!props.view.editing} />}</Show>
}

const same = (a: Condition, b: Condition) => JSON.stringify(pruned(a)) === JSON.stringify(pruned(b))

const labelsOf = (c: Condition, folderName: FolderName) =>
  new Set(
    chipsOf(c, () => {}, folderName)
      .nodes.flatMap((n) => (isChipGroup(n) ? n.chips : [n]))
      .map((x) => x.label),
  )

function Body(props: { folder: SmartFolder; editing: boolean }) {
  const page = usePage()
  const { lib } = useLibrary()
  const nav = useNav()
  const edits = useEdits()
  const overlay = useOverlay()
  const pins = usePins()
  const shown = useShown()
  const id = () => props.folder.id
  const all = () => lib().items
  // 列で編集するのは下書き。「保存」を押したときだけスマートフォルダに書き込む
  const c = createCollection({
    kind: 'smart',
    items: all,
    facets: ['kind', 'tag', 'folder', 'age', 'state'],
    filter: props.folder.filter,
  })
  const dirty = () => !same(c.filter(), props.folder.filter)
  // タグの名前の変更などで保存した条件が変わったとき、編集していなければ下書きも合わせる
  createEffect(
    () => props.folder.filter,
    (next, prev) => {
      if (prev && same(c.filter(), prev)) c.setFilter(next)
    },
  )
  const saved = createMemo(() => labelsOf(props.folder.filter, c.facts.folderName))

  let scroll!: HTMLDivElement
  let title: HTMLInputElement | undefined

  const items = createMemo(() => c.arrange(all()))
  const split = createMemo(() => splitPinned(items(), lib().pins))
  const order = createMemo(() => [...split().pinned, ...split().rest].map((it) => it.id))

  const rename = () => {
    title?.focus()
    title?.select()
  }
  const remove = useRemoveSmartFolder()
  const openMenu = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    overlay.menu({
      label: 'その他',
      anchor: e.currentTarget,
      items: [
        { label: 'サイドバーにピン留め', icon: 'pin', onSelect: () => pins.add({ s: 'smart', id: id() }) },
        { label: '名前を変更', icon: 'rename', keys: 'F2', onSelect: rename },
        'separator',
        { label: '削除', icon: 'trash', danger: true, onSelect: () => void remove(id()) },
      ],
    })
  const open = (it: Item, o?: OpenIn) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v, o)
  }
  useActions(() => [{ id: 'rename', label: '名前を変更', keys: 'F2', run: rename }])
  // 作ったばかりのスマートフォルダは、名前を入力できるようにし、絞り込みの列を開く。新しいタブは少し遅れて見えるようになり、見えるまではフォーカスできない
  let fresh = true
  createEffect(
    () => props.editing && shown(),
    (on) => {
      if (!on || !fresh) return
      fresh = false
      c.setFilterOpen(true)
      rename()
    },
  )

  return (
    <div class={shared.root}>
      <PageBar meta={`${items().length} 件`}>
        <ViewTools c={c} />
        <ItemSort c={c} />
        <FilterToggle c={c} />
        <IconButton icon="more" label="その他" aria-haspopup="menu" onClick={openMenu} />
      </PageBar>
      <div ref={scroll} class={shared.main}>
        <header class={head.head}>
          <h1 class={head.title}>
            <Icon name="smartFolder" size={24} class={styles.icon} />
            <NameField
              class={head.name}
              target={id()}
              value={props.folder.name}
              onChange={(to) => edits.renameSmartFolder(id(), to)}
              ref={(el) => (title = el)}
            />
          </h1>
          <div class={styles.chips}>
            <Show when={narrowing(c.filter())} fallback={<p class={head.desc}>条件はまだありません</p>}>
              <ConditionChips chips={c.chips()} unsaved={(x) => !saved().has(x.label)} />
            </Show>
          </div>
        </header>
        <SelectArea class={shared.content} order={order}>
          <Show
            when={all().length}
            fallback={<EmptyState class={shared.empty} icon="grid" text="まだ項目がありません" />}
          >
            <Show
              when={items().length}
              fallback={<EmptyState class={shared.empty} icon="filter" text="一致する項目がありません" />}
            >
              <PinnedGrids c={c} pinned={split().pinned} rest={split().rest} scroll={() => scroll} onOpen={open} />
            </Show>
          </Show>
        </SelectArea>
      </div>
      <FilterSide
        c={c}
        foot={
          <>
            <Button size="sm" variant="quiet" disabled={!dirty()} onClick={() => c.setFilter(props.folder.filter)}>
              元に戻す
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!dirty()}
              onClick={() => edits.saveSmartFolder(id(), c.filter())}
            >
              保存
            </Button>
          </>
        }
      />
    </div>
  )
}
