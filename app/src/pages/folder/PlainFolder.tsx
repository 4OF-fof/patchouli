import { For, Show, createMemo, createSignal } from 'solid-js'
import { useLibrary, useNav } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type Folder, extensionOf, folderIcon, folderKind } from '../../model/folder'
import { type Item, facesOf, thumbOf } from '../../model/library'
import { PageBar } from '@patchouli/frame'
import { usePlaceDrop } from '../../shell/carry'
import { usePage } from '../../shell/page'
import type { OpenIn } from '../../shell/tabs/newTab'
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
import { useFolderActions } from './actions'
import { MissingNotice } from './MissingNotice'
import styles from '../collection/Collection.module.css'

/**
 * フォルダの中の項目とフォルダのカードを並べる。拡張フォルダは、種類を処理するプラグインがないことを知らせる帯も出す。
 * list は、詳細表示のある拡張フォルダで素材の一覧を選んだとき。詳細表示に戻るボタンを出す。
 */
export function PlainFolder(props: { folder: Folder; list?: boolean }) {
  const page = usePage()
  const { lib } = useLibrary()
  const nav = useNav()
  const id = () => props.folder.id
  const here = () => ({ folder: id() })
  const actions = useFolderActions({ notes: here })
  const placeDrop = usePlaceDrop()
  const type = () => extensionOf(props.folder)
  const kind = () => {
    const t = type()
    return t === undefined ? undefined : folderKind(lib().formats, t)
  }
  const all = () => lib().inFolder(id())
  const c = createCollection({ kind: 'folder', items: all, facets: ['kind', 'tag', 'age', 'state'] })
  const [flat, setFlat] = createSignal(false)

  let scroll!: HTMLDivElement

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

  const open = (it: Item, o?: OpenIn) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v, o)
  }

  return (
    <div class={styles.root}>
      <PageBar meta={meta()}>
        <Show when={props.list && kind()}>
          {(k) => (
            <Button variant="quiet" icon="plugin" onClick={() => page.open({ s: 'folder', id: id() })}>
              {k().name}を開く
            </Button>
          )}
        </Show>
        <Button
          variant="quiet"
          icon="plus"
          aria-haspopup="menu"
          onClick={(e) => actions.create(e.currentTarget, here(), { kinds: true })}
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
      <div ref={scroll} class={styles.main}>
        <SelectArea class={styles.content} order={order}>
          <Show when={!kind() && type()}>
            {(t) => <MissingNotice type={t()} detail="中の素材の操作のみ可能です" />}
          </Show>
          <FilterChips c={c} shown={all().filter(c.match()).length} total={all().length} />
          <Show
            when={all().length || folders().length}
            fallback={
              <EmptyState class={styles.empty} icon={type() ? 'project' : 'group'} text="項目はまだありません" />
            }
          >
            <Show when={folders().length || items().length} fallback={<NoMatch c={c} />}>
              <Show when={folders().length}>
                <FolderSection label="フォルダ" count={folders().length}>
                  <For each={folders()}>
                    {(f) => (
                      <FolderCard
                        name={f.name}
                        icon={folderIcon(f, lib().formats)}
                        count={lib().inFolder(f.id).length}
                        faces={facesOf(lib(), f.id).map((it) => thumbOf(it, 'S'))}
                        size={c.size()}
                        onOpen={(o) => page.open({ s: 'folder', id: f.id }, o)}
                        onMenu={(e) => actions.menu(e, f)}
                        drop={placeDrop({ folder: f.id }, () => page.open({ s: 'folder', id: f.id }))}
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
                movable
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
