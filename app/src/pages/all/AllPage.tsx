import { For, Show, createMemo, createSignal } from 'solid-js'
import { useLibrary } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type Library, ROOT, facesOf, thumbOf } from '../../model/library'
import { PageBar } from '@patchouli/frame'
import { usePlaceDrop } from '../../shell/carry'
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
  createRows,
} from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import { SaveSmartFolder } from '../collection/SaveSmartFolder'
import { useFolderActions } from '../folder/actions'
import styles from '../collection/Collection.module.css'

/** 印のないフォルダの中にあるフォルダ */
const groupedIn = (lib: Library) =>
  new Set(lib.folders.filter((f) => lib.folderPath(f.id).some((x) => x.type === null)).map((f) => f.id))

/** すべての項目の一覧。フォルダ・ピン留めした項目・フォルダに入っていない項目の順に並べる。 */
export function AllPage() {
  const page = usePage()
  const { lib } = useLibrary()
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
  const { rows, order, open } = createRows(c, deep, (a, d) => {
    const l = lib()
    const pins = new Set(l.pins)
    // 印のないフォルダの中の項目は、フォルダのカードにまとめる
    const grouped = d ? undefined : groupedIn(l)
    return {
      pinned: l.pins.flatMap((id) => l.byId.get(id) ?? []).filter(a.match),
      rest: a.arrange(l.items.filter((it) => !pins.has(it.id) && (it.folder === null || !grouped?.has(it.folder)))),
    }
  })
  const pinned = () => rows().pinned
  const rest = () => rows().rest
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
  const total = () => lib().items.length
  const meta = () => (c.narrowed() ? undefined : `${total()} 件`)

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
          <FilterChips c={c} shown={pinned().length + rest().length} total={total()} />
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
