import { For, Show, createMemo, createSignal } from 'solid-js'
import { useEdits, useLibrary, useNav, usePins, usePlugins } from '../../app/services'
import { FolderItemCard } from '../../media/FolderItemCard/FolderItemCard'
import { Thumb } from '../../media/Thumb/Thumb'
import { NO_CONDITION, describe, matcher } from '../../model/condition'
import { type Folder, extensionOf, folderKind, isFolderItem, missingText, splitType } from '../../model/folder'
import {
  FOLDER_ITEM_RATIO,
  type Item,
  ROOT,
  coverOf,
  coverTile,
  facesIn,
  newerFirst,
  newestMoved,
  thumbOf,
} from '../../model/library'
import { folderKinds } from '../../plugins/formats'
import type { SmartFolder } from '../../model/smartFolder'
import { PageBar } from '@patchouli/frame'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { type OpenIn, middleClick } from '../../shell/tabs/newTab'
import { Button, EmptyState, Icon, NameDialog } from '@patchouli/ui'
import { SortButton } from '../../shell/band/SortButton'
import { Presence } from '@patchouli/motion'
import { Heading, useFacts } from '../collection/collection'
import { useRemoveSmartFolder } from '../smart/remove'
import { useFolderActions } from '../folder/actions'
import shared from '../collection/Collection.module.css'
import styles from './CollectionsPage.module.css'

type ProjectSort = 'moved' | 'name' | 'count'

const SORTS: { value: ProjectSort; label: string }[] = [
  { value: 'moved', label: '更新順' },
  { value: 'name', label: '名前順' },
  { value: 'count', label: '件数順' },
]

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ja')

interface SmartEntry {
  folder: SmartFolder
  /** ライブラリ全体で条件に一致する項目 */
  items: Item[]
  /** 一致する項目のうち、最も新しい更新が何日前か */
  moved: number
}

const byFolderName = (a: SmartEntry, b: SmartEntry) => byName(a.folder, b.folder)

interface KindSection {
  type: string
  label: string
  folders: Folder[]
  items: Item[]
}

/**
 * フォルダ。ピン留め・ライブラリの直下の印のないフォルダ・拡張フォルダとフォルダの素材の種類ごとのカード・スマートフォルダの行の順に並べる。
 */
export function CollectionsPage() {
  const page = usePage()
  const nav = useNav()
  const { lib, smartFolders } = useLibrary()
  const pins = usePins()
  const edits = useEdits()
  const overlay = useOverlay()
  const facts = useFacts()
  const removeSmartFolder = useRemoveSmartFolder()
  const actions = useFolderActions()
  const [sortBy, setSortBy] = createSignal<ProjectSort>('moved')
  const [renaming, setRenaming] = createSignal<SmartFolder>()

  const smartEntries = createMemo(() =>
    smartFolders().map((folder): SmartEntry => {
      const items = lib().items.filter(matcher(folder.filter, facts))
      return { folder, items, moved: newestMoved(items, 999) }
    }),
  )
  const smart = createMemo(() =>
    smartEntries().toSorted(
      sortBy() === 'name'
        ? byFolderName
        : sortBy() === 'count'
          ? (a, b) => b.items.length - a.items.length || byFolderName(a, b)
          : (a, b) => a.moved - b.moved || byFolderName(a, b),
    ),
  )
  const openSmart = (id: string, o?: OpenIn) => page.open({ s: 'smart', id }, o)
  const openSmartMenu = (e: MouseEvent, f: SmartFolder) => {
    e.preventDefault()
    overlay.menu({
      label: `スマートフォルダ「${f.name}」`,
      at: { x: e.clientX, y: e.clientY },
      items: [
        { label: '開く', icon: 'newTab', onSelect: () => openSmart(f.id, { newTab: true }) },
        { label: 'サイドバーにピン留め', icon: 'pin', onSelect: () => pins.add({ s: 'smart', id: f.id }) },
        { label: '名前を変更', icon: 'rename', onSelect: () => setRenaming(f) },
        'separator',
        { label: '削除', icon: 'trash', danger: true, onSelect: () => void removeSmartFolder(f.id) },
      ],
    })
  }
  const openCreate = (anchor: HTMLElement) =>
    actions.create(anchor, ROOT, {
      kinds: true,
      more: [{ label: 'スマートフォルダ', icon: 'smartFolder', onSelect: () => edits.newSmartFolder(NO_CONDITION) }],
    })

  // 印のないフォルダはライブラリの直下のものだけ、拡張フォルダはどこにあるものも並べる
  const listed = createMemo(() => [
    ...lib()
      .foldersIn(ROOT)
      .filter((f) => f.type === null),
    ...lib().extensions,
  ])
  const sortedFolders = createMemo(() => {
    const l = lib()
    const key = new Map(
      listed().map((f) => {
        const items = l.inFolder(f.id)
        if (sortBy() === 'count') return [f.id, -items.length]
        return [f.id, f.touched.startsWith('今日') ? 0 : newestMoved(items, 999)]
      }),
    )
    const k = (f: Folder) => key.get(f.id) ?? 0
    return listed().toSorted(sortBy() === 'name' ? byName : (a, b) => k(a) - k(b) || byName(a, b))
  })
  // そのフォルダだけを出すピンがあるもの
  const pinnedFolderIds = createMemo(
    () =>
      new Set(pins.list().flatMap((p) => (p.views.length === 1 && p.views[0]?.s === 'folder' ? [p.views[0].id] : []))),
  )
  const pinnedFolders = () => sortedFolders().filter((f) => pinnedFolderIds().has(f.id))
  const plainFolders = () => sortedFolders().filter((f) => f.type === null && !pinnedFolderIds().has(f.id))
  const folderItems = createMemo(() => lib().items.filter((it) => isFolderItem(it.ext)))
  // 拡張フォルダとフォルダの素材の種類ごとの節。kinds の順に並べ、プラグインがない種類は種類の値を見出しにして後ろに置く
  const kindSections = createMemo(() => {
    const formats = lib().formats
    const by = new Map<string, KindSection>()
    const sectionOf = (type: string) => {
      const s = by.get(type) ?? { type, label: formats.get(type)?.name ?? type, folders: [], items: [] }
      by.set(type, s)
      return s
    }
    for (const f of sortedFolders()) {
      const type = extensionOf(f)
      if (type !== undefined && !pinnedFolderIds().has(f.id)) sectionOf(type).folders.push(f)
    }
    for (const it of folderItems().toSorted(sortBy() === 'name' ? byName : (a, b) => newerFirst(a, b) || byName(a, b)))
      sectionOf(it.ext).items.push(it)
    const rank = new Map(folderKinds(formats).map((k, i) => [k.ext, i]))
    const rankOf = (s: KindSection) => rank.get(s.type) ?? rank.size
    return [...by.values()].toSorted((a, b) => rankOf(a) - rankOf(b) || a.type.localeCompare(b.type))
  })
  const open = (id: string, o?: OpenIn) => page.open({ s: 'folder', id }, o)
  const openItem = (it: Item, o?: OpenIn) => {
    const v = nav.itemView(it.id)
    if (v) page.open(v, o)
  }

  // そのスマートフォルダだけを出すピンがあるもの
  const pinnedIds = createMemo(
    () =>
      new Set(pins.list().flatMap((p) => (p.views.length === 1 && p.views[0]?.s === 'smart' ? [p.views[0].id] : []))),
  )
  const pinnedSmart = () => smart().filter((x) => pinnedIds().has(x.folder.id))
  const otherSmart = () => smart().filter((x) => !pinnedIds().has(x.folder.id))
  const folderCards = (list: () => Folder[]) => (
    <div class={styles.grid} data-reflow>
      <For each={list()}>
        {(f) => <TypedCard folder={f} onOpen={(o) => open(f.id, o)} onMenu={(e) => actions.menu(e, f)} />}
      </For>
    </div>
  )
  const folderItemCards = (list: () => Item[]) => (
    <div class={styles.folderItems} data-reflow>
      <For each={list()}>
        {(it) => (
          <button
            type="button"
            class={styles.folderItem}
            style={{ '--thumb-ar': FOLDER_ITEM_RATIO }}
            data-card
            aria-label={it.name}
            onClick={() => openItem(it)}
            {...middleClick((o) => openItem(it, o))}
          >
            <FolderItemCard item={it} />
          </button>
        )}
      </For>
    </div>
  )
  const rows = (list: () => SmartEntry[]) => (
    <div class={styles.rows}>
      <For each={list()} keyed={(x) => x.folder.id}>
        {(x) => (
          <SmartRow
            entry={x()}
            onOpen={(o) => openSmart(x().folder.id, o)}
            onMenu={(e) => openSmartMenu(e, x().folder)}
          />
        )}
      </For>
    </div>
  )

  const total = () => listed().length + folderItems().length + smartFolders().length
  const pinnedCount = () => pinnedFolders().length + pinnedSmart().length

  return (
    <div class={shared.root}>
      <PageBar meta={`${total()} 件`}>
        <Button variant="quiet" icon="plus" aria-haspopup="menu" onClick={(e) => openCreate(e.currentTarget)}>
          作成
        </Button>
        <SortButton options={SORTS} value={sortBy()} onChange={setSortBy} />
      </PageBar>
      <div class={shared.main}>
        <div class={styles.content}>
          <Show
            when={total()}
            fallback={<EmptyState class={shared.empty} icon="collection" text="フォルダはまだありません" />}
          >
            <Show when={pinnedCount()}>
              <Heading class={styles.heading} label="ピン留め" count={pinnedCount()} />
              <Show when={pinnedFolders().length}>{folderCards(pinnedFolders)}</Show>
              <Show when={pinnedSmart().length}>{rows(pinnedSmart)}</Show>
            </Show>
            <Show when={plainFolders().length}>
              <Heading class={styles.heading} label="フォルダ" count={plainFolders().length} />
              {folderCards(plainFolders)}
            </Show>
            <For each={kindSections()} keyed={(k) => k.type}>
              {(k) => (
                <>
                  <Heading class={styles.heading} label={k().label} count={k().folders.length + k().items.length} />
                  <Show when={k().folders.length}>{folderCards(() => k().folders)}</Show>
                  <Show when={k().items.length}>{folderItemCards(() => k().items)}</Show>
                </>
              )}
            </For>
            <Show when={otherSmart().length}>
              <Heading class={styles.heading} label="スマートフォルダ" count={otherSmart().length} />
              {rows(otherSmart)}
            </Show>
          </Show>
        </div>
      </div>
      <Presence when={renaming()} keyed>
        {(f) => (
          <NameDialog
            open
            name={f.name}
            onConfirm={(to) => edits.renameSmartFolder(f.id, to)}
            onClose={() => setRenaming(undefined)}
          />
        )}
      </Presence>
      {actions.dialogs()}
    </div>
  )
}

function SmartRow(props: { entry: SmartEntry; onOpen: (o?: OpenIn) => void; onMenu: (e: MouseEvent) => void }) {
  const { lib } = useLibrary()
  const facts = useFacts()
  const faces = createMemo(() => facesIn(lib(), props.entry.items).map((it) => thumbOf(it, 'S')))
  return (
    <button
      type="button"
      class={styles.srow}
      onClick={() => props.onOpen()}
      {...middleClick((o) => props.onOpen(o))}
      onContextMenu={(e) => props.onMenu(e)}
    >
      <span class={styles.srowFaces} aria-hidden="true">
        <For each={[0, 1, 2]}>
          {(i) => (
            <span class={styles.face}>
              <Show when={faces()[i]}>{(f) => <Thumb {...f()} menu={false} />}</Show>
            </span>
          )}
        </For>
      </span>
      <span class={styles.srowMain}>
        <span class={styles.srowName}>
          <Icon name="smartFolder" size={14} />
          <span class={styles.ell}>{props.entry.folder.name}</span>
        </span>
        <span class={[styles.srowCond, styles.ell]}>
          {describe(props.entry.folder.filter, facts.folderName) || '条件なし'}
        </span>
      </span>
      <span class={styles.srowCount}>{props.entry.items.length} 件</span>
    </button>
  )
}

/** フォルダのカード。中の素材と件数を並べ、拡張フォルダの種類のプラグインがなければそのわけを出す。 */
function TypedCard(props: { folder: Folder; onOpen: (o?: OpenIn) => void; onMenu: (e: MouseEvent) => void }) {
  const { lib } = useLibrary()
  const plugins = usePlugins()
  const type = () => extensionOf(props.folder)
  const kind = () => {
    const t = type()
    return t === undefined ? undefined : folderKind(lib().formats, t)
  }
  const missing = () => {
    const t = type()
    return t !== undefined && !kind() ? t : undefined
  }
  const icon = () => (type() === undefined ? 'folder' : (kind()?.icon ?? 'warning'))
  const faces = createMemo(() => coverOf(lib(), props.folder, 5).map(coverTile))
  return (
    <button
      type="button"
      class={styles.card}
      onClick={() => props.onOpen()}
      {...middleClick((o) => props.onOpen(o))}
      onContextMenu={(e) => props.onMenu(e)}
    >
      <span class={styles.faces} data-n={faces().length} aria-hidden="true">
        <Show when={faces().length} fallback={<Icon name={icon()} size={24} />}>
          <For each={faces()} keyed={false}>
            {(f) => (
              <span class={styles.face}>
                <Thumb {...f()} menu={false} />
              </span>
            )}
          </For>
        </Show>
      </span>
      <span class={styles.row}>
        <span class={styles.name}>{props.folder.name}</span>
        <span class={styles.faint}>{props.folder.touched}</span>
      </span>
      <span class={styles.desc}>{lib().inFolder(props.folder.id).length} 件</span>
      <Show when={missing()}>
        {(t) => (
          <span class={[styles.row, styles.missing]}>
            <Icon name="warning" size={14} />
            <span class={styles.ell}>{missingText(t(), plugins.pluginOf(splitType(t()).plugin))}</span>
          </span>
        )}
      </Show>
    </button>
  )
}
