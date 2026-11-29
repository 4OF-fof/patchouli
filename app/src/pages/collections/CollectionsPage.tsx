import { For, Show, createMemo, createSignal } from 'solid-js'
import { useBackend, useEdits, useLibrary, usePins, usePlugins } from '../../app/services'
import { Thumb } from '../../media/Thumb/Thumb'
import { NO_CONDITION, describe, matcher } from '../../model/condition'
import { type Folder, folderScreen, missingText, splitType } from '../../model/folder'
import { type Item, type Project, coverOf, coverTile, facesIn, newestMoved, thumbOf } from '../../model/library'
import type { SmartFolder } from '../../model/smartFolder'
import { PageBar } from '@patchouli/frame'
import { RenameDialog } from '../../shell/dialogs/RenameDialog'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { middleClick } from '../../shell/tabs/newTab'
import { Button, EmptyState, Icon, type IconRef, type MenuAction } from '@patchouli/ui'
import { SortButton } from '../../shell/band/SortButton'
import { Presence } from '@patchouli/motion'
import { Heading, useFacts } from '../collection/collection'
import { nextDue, taskCount } from '../project/due'
import { useRemoveProject } from '../project/remove'
import { useRemoveSmartFolder } from '../smart/remove'
import { useRemoveFolder } from '../folder/remove'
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

type Renaming = { kind: 'project' | 'smart' | 'folder'; id: string; name: string }

/** 作れる拡張フォルダの種類。 */
interface FolderKind {
  type: string
  label: string
  icon: IconRef
}

/** コレクション。ピン留め・プロジェクトのカード・拡張フォルダの種類ごとのカード・スマートフォルダの行の順に並べる。 */
export function CollectionsPage() {
  const page = usePage()
  const backend = useBackend()
  const { lib, screens, folders, smartFolders } = useLibrary()
  const pins = usePins()
  const edits = useEdits()
  const overlay = useOverlay()
  const facts = useFacts()
  const removeProject = useRemoveProject()
  const removeSmartFolder = useRemoveSmartFolder()
  const removeFolder = useRemoveFolder()
  const [sortBy, setSortBy] = createSignal<ProjectSort>('moved')
  const [renaming, setRenaming] = createSignal<Renaming>()
  const [creating, setCreating] = createSignal<FolderKind>()

  const smart = createMemo(() => {
    const entries = smartFolders().map((folder): SmartEntry => {
      const items = lib().items.filter(matcher(folder.filter, facts))
      return { folder, items, moved: newestMoved(items, 999) }
    })
    return entries.toSorted(
      sortBy() === 'name'
        ? byFolderName
        : sortBy() === 'count'
          ? (a, b) => b.items.length - a.items.length || byFolderName(a, b)
          : (a, b) => a.moved - b.moved || byFolderName(a, b),
    )
  })
  const openSmart = (id: string, newTab = false) => page.open({ s: 'smart', id }, { newTab })
  const openSmartMenu = (e: MouseEvent, f: SmartFolder) => {
    e.preventDefault()
    overlay.menu({
      label: `スマートフォルダ「${f.name}」`,
      at: { x: e.clientX, y: e.clientY },
      items: [
        { label: '新しいタブで開く', icon: 'newTab', onSelect: () => openSmart(f.id, true) },
        { label: 'サイドバーにピン留め', icon: 'pin', onSelect: () => pins.add({ s: 'smart', id: f.id }) },
        {
          label: '名前を変更',
          icon: 'rename',
          onSelect: () => setRenaming({ kind: 'smart', id: f.id, name: f.name }),
        },
        'separator',
        { label: '削除', icon: 'trash', danger: true, onSelect: () => void removeSmartFolder(f.id) },
      ],
    })
  }
  // 有効なプラグインが画面を持つ種類。1 つの種類に画面が 2 つあっても 1 つだけ出す
  const kinds = createMemo(() => {
    const seen = new Set<string>()
    return screens().flatMap((s): FolderKind[] => {
      const type = s.folder && `${s.plugin}/${s.folder}`
      if (!type || seen.has(type)) return []
      seen.add(type)
      return [{ type, label: s.label, icon: s.icon }]
    })
  })
  const openCreate = (anchor: HTMLElement) =>
    overlay.menu({
      label: 'コレクションを作成',
      anchor,
      items: [
        {
          label: 'プロジェクト',
          icon: 'project',
          disabled: !backend.createProject,
          onSelect: () => void edits.createProject(),
        },
        { label: 'スマートフォルダ', icon: 'smartFolder', onSelect: () => edits.newSmartFolder(NO_CONDITION) },
        ...(backend.folders && kinds().length
          ? [
              'separator' as const,
              ...kinds().map((k): MenuAction => ({ label: k.label, icon: k.icon, onSelect: () => setCreating(k) })),
            ]
          : []),
      ],
    })

  const sortedFolders = createMemo(() =>
    folders().toSorted(sortBy() === 'name' ? byName : (a, b) => b.mtime - a.mtime || byName(a, b)),
  )
  // その拡張フォルダだけを出すピンがあるもの
  const pinnedFolderIds = createMemo(
    () =>
      new Set(pins.list().flatMap((p) => (p.views.length === 1 && p.views[0]?.s === 'folder' ? [p.views[0].id] : []))),
  )
  const pinnedFolders = () => sortedFolders().filter((f) => pinnedFolderIds().has(f.id))
  const labelOfType = (type: string) => folderScreen(screens(), type)?.label ?? type
  // プラグインがない種類は、種類の値をそのまま見出しにする
  const folderKinds = createMemo(() => {
    const by = new Map<string, Folder[]>()
    for (const f of sortedFolders()) if (!pinnedFolderIds().has(f.id)) by.set(f.type, [...(by.get(f.type) ?? []), f])
    return [...by]
      .map(([type, list]) => ({ type, label: labelOfType(type), list }))
      .toSorted((a, b) => a.label.localeCompare(b.label, 'ja'))
  })
  const openFolder = (id: string, newTab = false) => page.open({ s: 'folder', id }, { newTab })
  const openFolderMenu = (e: MouseEvent, f: Folder) => {
    e.preventDefault()
    overlay.menu({
      label: `${labelOfType(f.type)}「${f.name}」`,
      at: { x: e.clientX, y: e.clientY },
      items: [
        { label: '新しいタブで開く', icon: 'newTab', onSelect: () => openFolder(f.id, true) },
        { label: 'サイドバーにピン留め', icon: 'pin', onSelect: () => pins.add({ s: 'folder', id: f.id }) },
        {
          label: '名前を変更',
          icon: 'rename',
          disabled: !backend.folders,
          onSelect: () => setRenaming({ kind: 'folder', id: f.id, name: f.name }),
        },
        'separator',
        {
          label: '削除',
          icon: 'trash',
          danger: true,
          disabled: !backend.folders,
          onSelect: () => void removeFolder(f),
        },
      ],
    })
  }

  // 種類付きのプロジェクトは、拡張フォルダとして並べる
  const sorted = createMemo(() => {
    const l = lib()
    const plain = l.projects.filter((p) => p.type === undefined)
    const key = new Map(
      plain.map((p) => {
        const items = l.inProject(p.id)
        if (sortBy() === 'count') return [p.id, -items.length]
        return [p.id, p.touched.startsWith('今日') ? 0 : newestMoved(items, 999)]
      }),
    )
    const k = (p: Project) => key.get(p.id) ?? 0
    return plain.toSorted(sortBy() === 'name' ? byName : (a, b) => k(a) - k(b) || byName(a, b))
  })
  // そのプロジェクトだけを出すピンがあるもの
  const pinnedProjects = createMemo(
    () =>
      new Set(pins.list().flatMap((p) => (p.views.length === 1 && p.views[0]?.s === 'project' ? [p.views[0].id] : []))),
  )
  const pinned = () => sorted().filter((p) => pinnedProjects().has(p.id))
  const others = () => sorted().filter((p) => !pinnedProjects().has(p.id))
  // そのスマートフォルダだけを出すピンがあるもの
  const pinnedIds = createMemo(
    () =>
      new Set(pins.list().flatMap((p) => (p.views.length === 1 && p.views[0]?.s === 'smart' ? [p.views[0].id] : []))),
  )
  const pinnedSmart = () => smart().filter((x) => pinnedIds().has(x.folder.id))
  const otherSmart = () => smart().filter((x) => !pinnedIds().has(x.folder.id))
  const open = (id: string, newTab = false) => {
    page.open({ s: 'project', id }, { newTab })
  }
  const openMenu = (e: MouseEvent, p: Project) => {
    e.preventDefault()
    const { id, name } = p
    const tools = screens().flatMap((s): MenuAction[] =>
      s.project
        ? [
            {
              label: s.project,
              icon: s.icon,
              onSelect: () => page.open({ s: 'screen', plugin: s.plugin, id: s.id, project: id }),
            },
          ]
        : [],
    )
    overlay.menu({
      label: `プロジェクト「${name}」`,
      at: { x: e.clientX, y: e.clientY },
      items: [
        { label: '新しいタブで開く', icon: 'newTab', onSelect: () => open(id, true) },
        {
          label: 'サイドバーにピン留め',
          icon: 'pin',
          onSelect: () => pins.add({ s: 'project', id }),
        },
        {
          label: '名前を変更',
          icon: 'rename',
          disabled: !backend.renameProject,
          onSelect: () => setRenaming({ kind: 'project', id, name }),
        },
        ...(tools.length ? ['separator' as const, ...tools] : []),
        'separator',
        {
          label: '削除',
          icon: 'trash',
          danger: true,
          disabled: !backend.deleteProject,
          onSelect: () => void removeProject(id),
        },
      ],
    })
  }

  const projectCards = (list: () => Project[]) => (
    <For each={list()} keyed={(p) => p.id}>
      {(p) => <Card project={p()} onOpen={() => open(p().id)} onMenu={(e) => openMenu(e, p())} />}
    </For>
  )
  const folderCards = (list: () => Folder[]) => (
    <For each={list()} keyed={(f) => f.id}>
      {(f) => <TypedCard folder={f()} onOpen={() => openFolder(f().id)} onMenu={(e) => openFolderMenu(e, f())} />}
    </For>
  )
  const rows = (list: () => SmartEntry[]) => (
    <div class={styles.rows}>
      <For each={list()} keyed={(x) => x.folder.id}>
        {(x) => (
          <SmartRow entry={x()} onOpen={() => openSmart(x().folder.id)} onMenu={(e) => openSmartMenu(e, x().folder)} />
        )}
      </For>
    </div>
  )

  const total = () => sorted().length + folders().length + smartFolders().length
  const pinnedCount = () => pinned().length + pinnedFolders().length + pinnedSmart().length

  return (
    <div class={shared.root}>
      <PageBar meta={`${total()} 件`}>
        <Button variant="quiet" icon="plus" aria-haspopup="menu" onClick={(e) => openCreate(e.currentTarget)}>
          コレクションを作成
        </Button>
        <SortButton options={SORTS} value={sortBy()} onChange={setSortBy} />
      </PageBar>
      <div class={shared.main}>
        <div class={styles.content}>
          <Show
            when={total()}
            fallback={<EmptyState class={shared.empty} icon="collection" text="まだコレクションがありません" />}
          >
            <Show when={pinnedCount()}>
              <Heading class={styles.heading} label="ピン留め" count={pinnedCount()} />
              <Show when={pinned().length + pinnedFolders().length}>
                <div class={styles.grid} data-reflow>
                  {projectCards(pinned)}
                  {folderCards(pinnedFolders)}
                </div>
              </Show>
              <Show when={pinnedSmart().length}>{rows(pinnedSmart)}</Show>
            </Show>
            <Show when={others().length}>
              <Heading class={styles.heading} label="プロジェクト" count={others().length} />
              <div class={styles.grid} data-reflow>
                {projectCards(others)}
              </div>
            </Show>
            <For each={folderKinds()} keyed={(k) => k.type}>
              {(k) => (
                <>
                  <Heading class={styles.heading} label={k().label} count={k().list.length} />
                  <div class={styles.grid} data-reflow>
                    {folderCards(() => k().list)}
                  </div>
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
        {(r) => (
          <RenameDialog
            name={r.name}
            onRename={(to) =>
              r.kind === 'smart'
                ? edits.renameSmartFolder(r.id, to)
                : r.kind === 'folder'
                  ? edits.renameFolder(r.id, to)
                  : edits.renameProject(r.id, to)
            }
            onClose={() => setRenaming(undefined)}
          />
        )}
      </Presence>
      <Presence when={creating()} keyed>
        {(k) => (
          <RenameDialog
            name={k.label}
            create={`${k.label}を作成`}
            onRename={(name) => void edits.createFolder(k.type, name)}
            onClose={() => setCreating(undefined)}
          />
        )}
      </Presence>
    </div>
  )
}

function SmartRow(props: { entry: SmartEntry; onOpen: () => void; onMenu: (e: MouseEvent) => void }) {
  const { lib } = useLibrary()
  const faces = () => facesIn(lib(), props.entry.items).map((it) => thumbOf(it, 'S'))
  return (
    <button
      type="button"
      class={styles.srow}
      onClick={() => props.onOpen()}
      {...middleClick(() => props.onOpen())}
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
          {describe(props.entry.folder.filter, (id) => lib().projectBy.get(id)?.name) || '条件なし'}
        </span>
      </span>
      <span class={styles.srowCount}>{props.entry.items.length} 件</span>
    </button>
  )
}

/** 拡張フォルダのカード。表紙は受け持つプラグインが決め、プラグインがなければそのわけを出す。
 * 中を素材として扱うもので表紙がなければ、中の素材を並べる。 */
function TypedCard(props: { folder: Folder; onOpen: () => void; onMenu: (e: MouseEvent) => void }) {
  const backend = useBackend()
  const { lib, screens } = useLibrary()
  const plugins = usePlugins()
  const screen = () => folderScreen(screens(), props.folder.type)
  const plugin = () => plugins.pluginOf(splitType(props.folder.type).plugin)
  const faces = () => {
    const image = props.folder.cover.image
    const src = image && backend.folders?.url(props.folder.name, image, props.folder.mtime)
    if (src) return [{ src }]
    const p = props.folder.assets ? lib().projectBy.get(props.folder.id) : undefined
    return p ? coverOf(lib(), p, 5).map(coverTile) : []
  }
  return (
    <button
      type="button"
      class={styles.card}
      onClick={() => props.onOpen()}
      {...middleClick(() => props.onOpen())}
      onContextMenu={(e) => props.onMenu(e)}
    >
      <span class={styles.faces} data-n={faces().length} aria-hidden="true">
        <Show when={faces().length} fallback={<Icon name={screen()?.icon ?? 'warning'} size={24} />}>
          <For each={faces()}>
            {(f) => (
              <span class={styles.face}>
                <Thumb {...f} menu={false} />
              </span>
            )}
          </For>
        </Show>
      </span>
      <span class={styles.row}>
        <span class={styles.name}>{props.folder.name}</span>
        <span class={styles.faint}>{props.folder.touched}</span>
      </span>
      <span class={styles.desc}>{props.folder.cover.text ?? ''}</span>
      <Show
        when={screen()}
        fallback={
          <span class={[styles.row, styles.missing]}>
            <Icon name="warning" size={14} />
            <span class={styles.ell}>{missingText(props.folder.type, plugin())}</span>
          </span>
        }
      >
        {(s) => (
          <span class={styles.row}>
            <span class={styles.ell}>{s().label}</span>
            <span class={styles.grow} />
            <span class={[styles.faint, styles.ell]}>{plugin()?.name ?? ''}</span>
          </span>
        )}
      </Show>
    </button>
  )
}

function Card(props: { project: Project; onOpen: () => void; onMenu: (e: MouseEvent) => void }) {
  const { lib } = useLibrary()
  const name = () => props.project.name
  const items = () => lib().inProject(props.project.id)
  const week = () => items().filter((i) => i.moved <= 7).length
  const desc = () => {
    const d = props.project.cover.find((c) => c.type === 'desc')
    return d?.type === 'desc' ? d.text : ''
  }
  const due = () => nextDue(lib(), props.project.cover)
  const tasks = () => taskCount(props.project.cover)
  const faces = () => coverOf(lib(), props.project, 5).map(coverTile)
  return (
    <button
      type="button"
      class={styles.card}
      onClick={() => props.onOpen()}
      {...middleClick(() => props.onOpen())}
      onContextMenu={(e) => props.onMenu(e)}
    >
      <span class={styles.faces} data-n={faces().length} aria-hidden="true">
        <Show when={faces().length} fallback={<Icon name="project" size={24} />}>
          <For each={faces()}>
            {(f) => (
              <span class={styles.face}>
                <Thumb {...f} menu={false} />
              </span>
            )}
          </For>
        </Show>
      </span>
      <span class={styles.row}>
        <span class={styles.name}>{name()}</span>
        <span class={styles.faint}>{props.project.touched}</span>
      </span>
      <span class={styles.desc}>{desc()}</span>
      <span class={styles.row}>
        <span>{items().length} 件</span>
        <span data-on={week() > 0 || undefined} class={styles.week}>
          今週 +{week()}
        </span>
        <span class={styles.grow} />
        <Show when={due()} fallback={<span class={styles.faint}>期日なし</span>}>
          {(d) => (
            <span class={styles.due} data-late={d().late || undefined}>
              {d().label}・{d().left}
            </span>
          )}
        </Show>
      </span>
      <span class={styles.tasks} data-hidden={!tasks()?.total || undefined}>
        <span class={styles.bar}>
          <span
            class={styles.fill}
            style={{ width: `${tasks()?.total ? (tasks()!.done / tasks()!.total) * 100 : 0}%` }}
          />
        </span>
        タスク {tasks()?.done ?? 0} / {tasks()?.total ?? 0}
      </span>
    </button>
  )
}
