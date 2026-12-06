import { For, Show, createMemo, createSignal } from 'solid-js'
import { useLibrary, useNav } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type Item, ROOT, facesOf, thumbOf } from '../../model/library'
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
import { SaveSmartFolder } from '../collection/SaveSmartFolder'
import { useFolderActions } from '../folder/actions'
import styles from '../collection/Collection.module.css'

/** すべての項目の一覧。フォルダ・ピン留めした項目・フォルダに入っていない項目の順に並べる。 */
export function AllPage() {
  const page = usePage()
  const { lib } = useLibrary()
  const nav = useNav()
  const actions = useFolderActions({ notes: () => ROOT })
  const placeDrop = usePlaceDrop()
  const c = createCollection({
    kind: 'all',
    items: () => lib().items,
    facets: ['kind', 'tag', 'folder', 'age', 'state'],
  })
  const [flat, setFlat] = createSignal(false)

  let scroll!: HTMLDivElement

  // 絞り込んでいるときは、フォルダの中まで探す
  const deep = () => flat() || c.narrowed()
  const pinned = createMemo(() =>
    lib()
      .pins.flatMap((id) => lib().byId.get(id) ?? [])
      .filter(c.match()),
  )
  // 印のないフォルダの中の項目は、フォルダのカードにまとめる
  const grouped = createMemo(
    () =>
      new Set(
        lib()
          .folders.filter((f) =>
            lib()
              .folderPath(f.id)
              .some((x) => x.type === null),
          )
          .map((f) => f.id),
      ),
  )
  const rest = createMemo(() => {
    const pins = new Set(lib().pins)
    return c.arrange(
      lib().items.filter((it) => !pins.has(it.id) && (deep() || it.folder === null || !grouped().has(it.folder))),
    )
  })
  // 外側に印のないフォルダがない、印のないフォルダ。拡張フォルダの中にあるものも並べる
  const folders = createMemo(() =>
    deep()
      ? []
      : lib()
          .folders.filter(
            (f) =>
              f.type === null &&
              !lib()
                .folderPath(f.id)
                .slice(0, -1)
                .some((x) => x.type === null),
          )
          .toSorted((a, b) => a.name.localeCompare(b.name, 'ja')),
  )
  const order = createMemo(() => [...pinned(), ...rest()].map((it) => it.id))
  const total = () => lib().items.length
  const meta = () => (c.narrowed() ? undefined : `${total()} 件`)

  const open = (it: Item, o?: OpenIn) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v, o)
  }

  return (
    <div class={styles.root}>
      <PageBar meta={meta()}>
        <Button variant="quiet" icon="plus" aria-haspopup="menu" onClick={(e) => actions.create(e.currentTarget, ROOT)}>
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
          <FilterChips c={c} shown={lib().items.filter(c.match()).length} total={total()} />
          <Show when={total()} fallback={<EmptyState class={styles.empty} icon="grid" text="項目はまだありません" />}>
            <Show when={pinned().length || folders().length || rest().length} fallback={<NoMatch c={c} />}>
              <Show when={folders().length}>
                <FolderSection label="フォルダ" count={folders().length}>
                  <For each={folders()}>
                    {(g) => (
                      <FolderCard
                        name={g.name}
                        count={lib().inFolder(g.id).length}
                        faces={facesOf(lib(), g.id).map((it) => thumbOf(it, 'S'))}
                        size={c.size()}
                        onOpen={(o) => page.open({ s: 'folder', id: g.id }, o)}
                        onMenu={(e) => actions.menu(e, g)}
                        drop={placeDrop({ folder: g.id }, () => page.open({ s: 'folder', id: g.id }))}
                      />
                    )}
                  </For>
                </FolderSection>
              </Show>
              <PinnedGrids
                c={c}
                pinned={pinned()}
                rest={rest()}
                titled={folders().length > 0}
                scroll={() => scroll}
                movable
                onOpen={open}
              />
            </Show>
          </Show>
        </SelectArea>
      </div>
      <FilterSide c={c} tools={<SaveSmartFolder c={c} />} />
      {actions.dialogs()}
    </div>
  )
}
