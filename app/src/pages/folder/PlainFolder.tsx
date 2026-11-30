import { For, Show, createMemo, createSignal } from 'solid-js'
import { useLibrary, useNav } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type Folder, extensionOf, folderIcon, folderScreen } from '../../model/folder'
import { type Item, facesOf, thumbOf } from '../../model/library'
import { PageBar, PageSide } from '@patchouli/frame'
import { usePage } from '../../shell/page'
import { Button, EmptyState, IconButton } from '@patchouli/ui'
import {
  FilterChips,
  FilterSide,
  FilterToggle,
  FolderSection,
  ItemSort,
  NoMatch,
  PinnedGrids,
  ViewTools,
  createCollection,
} from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import { LibraryTree } from '../collection/LibraryTree'
import { useFolderActions } from './actions'
import { MissingNotice } from './MissingNotice'
import styles from '../collection/Collection.module.css'

/** フォルダの中の項目とフォルダのカードを並べる。拡張フォルダは種類の画面への入口か、画面がないことを知らせる帯も出す。 */
export function PlainFolder(props: { folder: Folder }) {
  const page = usePage()
  const { lib, screens } = useLibrary()
  const nav = useNav()
  const actions = useFolderActions()
  const id = () => props.folder.id
  const type = () => extensionOf(props.folder)
  const screen = () => {
    const t = type()
    return t === undefined ? undefined : folderScreen(screens(), t)
  }
  const all = () => lib().inFolder(id())
  const c = createCollection({ kind: 'folder', items: all, facets: ['kind', 'tag', 'age', 'state'] })
  const [flat, setFlat] = createSignal(false)

  let scroll!: HTMLDivElement

  const here = () => ({ folder: id() })
  // 絞り込んでいるときは、フォルダの中まで探す
  const deep = () => flat() || c.narrowed()
  const items = createMemo(() => c.arrange(deep() ? all() : lib().inPlace(here())))
  const folders = createMemo(() =>
    deep()
      ? []
      : lib()
          .foldersIn(here())
          .toSorted((a, b) => a.name.localeCompare(b.name, 'ja')),
  )
  const order = createMemo(() => items().map((it) => it.id))
  const meta = () => (c.narrowed() ? undefined : `${all().length} 件`)

  const open = (it: Item) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v)
  }

  return (
    <div class={styles.root}>
      <PageBar meta={meta()}>
        <Show when={screen()}>
          {(s) => (
            <Button variant="quiet" icon="plugin" onClick={() => page.open({ s: 'folder', id: id() })}>
              {s().label}を開く
            </Button>
          )}
        </Show>
        <Button
          variant="quiet"
          icon="plus"
          aria-haspopup="menu"
          onClick={(e) => actions.create(e.currentTarget, here())}
        >
          作成
        </Button>
        <ViewTools c={c} />
        <IconButton
          icon="subfolders"
          label="サブフォルダの項目も表示"
          pressed={flat()}
          onClick={() => setFlat(!flat())}
        />
        <ItemSort c={c} />
        <FilterToggle c={c} />
      </PageBar>
      <PageSide>
        <LibraryTree current={id()} onMenu={actions.menu} />
      </PageSide>
      <div ref={scroll} class={styles.main}>
        <SelectArea class={styles.content} order={order}>
          <Show when={!screen() && type()}>
            {(t) => <MissingNotice type={t()} detail="中の素材を扱うことだけができます。" />}
          </Show>
          <FilterChips c={c} shown={all().filter(c.match()).length} total={all().length} />
          <Show
            when={all().length || folders().length}
            fallback={
              <EmptyState class={styles.empty} icon={type() ? 'project' : 'group'} text="まだ項目がありません" />
            }
          >
            <Show when={folders().length || items().length} fallback={<NoMatch c={c} />}>
              <Show when={folders().length}>
                <FolderSection label="フォルダ" count={folders().length}>
                  <For each={folders()}>
                    {(f) => (
                      <FolderCard
                        name={f.name}
                        icon={folderIcon(f, screens())}
                        count={lib().inFolder(f.id).length}
                        faces={facesOf(lib(), f.id).map((it) => thumbOf(it, 'S'))}
                        size={c.size()}
                        onOpen={() => page.open({ s: 'folder', id: f.id })}
                        onMenu={(e) => actions.menu(e, f)}
                      />
                    )}
                  </For>
                </FolderSection>
              </Show>
              <PinnedGrids
                c={c}
                pinned={[]}
                rest={items()}
                titled={folders().length > 0}
                scroll={() => scroll}
                onOpen={open}
              />
            </Show>
          </Show>
        </SelectArea>
      </div>
      <FilterSide c={c} />
      {actions.dialogs()}
    </div>
  )
}
