import { For, Show, createMemo } from 'solid-js'
import type { ItemListShow } from '../../../plugins/sdk'
import { useLibrary, useNav } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { folderIcon } from '../../model/folder'
import { type Item, type Library, facesOf, hasTag, thumbOf } from '../../model/library'
import { usePage } from '../../shell/page'
import type { OpenIn } from '../../shell/tabs/newTab'
import { EmptyState } from '@patchouli/ui'
import {
  FilterChips,
  FilterSide,
  FolderSection,
  NoMatch,
  PinnedGrids,
  createCollection,
  splitPinned,
} from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import { useFolderActions } from '../folder/actions'
import shared from '../collection/Collection.module.css'

export type ScreenCollection = ReturnType<typeof createCollection>

/** show が指す項目。プラグインの絞り込みまでをかけ、画面の絞り込みはかけない */
export function itemsOf(lib: Library, p: ItemListShow): Item[] {
  const all = p.folder === undefined ? lib.items : p.deep ? lib.inFolder(p.folder) : lib.inPlace({ folder: p.folder })
  return all.filter((it) => (p.tags ?? []).every((t) => hasTag(it, t)) && (!p.exts?.length || p.exts.includes(it.ext)))
}

/** プラグインの画面に渡す素材の一覧。フォルダを指定したときは、中のフォルダのカードも並べる。 */
export function ScreenList(props: { show: ItemListShow; all: Item[]; c: ScreenCollection }) {
  const { lib } = useLibrary()
  const page = usePage()
  const nav = useNav()
  const actions = useFolderActions()
  const c = props.c
  let scroll!: HTMLDivElement

  const items = createMemo(() => c.arrange(props.all))
  const folders = createMemo(() => {
    const at = props.show.folder
    if (at === undefined || props.show.deep || c.narrowed()) return []
    return lib()
      .foldersIn({ folder: at })
      .toSorted((a, b) => a.name.localeCompare(b.name, 'ja'))
  })
  const split = createMemo(() => splitPinned(items(), lib().pins))
  const order = createMemo(() => [...split().pinned, ...split().rest].map((it) => it.id))
  const open = (it: Item, o?: OpenIn) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v, o)
  }

  return (
    <div class={shared.root}>
      <div ref={scroll} class={shared.main}>
        <SelectArea class={shared.content} order={order}>
          <FilterChips c={c} shown={props.all.filter(c.match()).length} total={props.all.length} />
          <Show
            when={props.all.length || folders().length}
            fallback={<EmptyState class={shared.empty} icon="box" text="まだ項目がありません" />}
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
                      />
                    )}
                  </For>
                </FolderSection>
              </Show>
              <Show when={items().length}>
                <PinnedGrids
                  c={c}
                  pinned={split().pinned}
                  rest={split().rest}
                  titled={folders().length > 0}
                  scroll={() => scroll}
                  onOpen={open}
                />
              </Show>
            </Show>
          </Show>
        </SelectArea>
      </div>
      <FilterSide c={c} />
      {actions.dialogs()}
    </div>
  )
}
