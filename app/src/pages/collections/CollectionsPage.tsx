import { For, Show, createMemo, createSignal } from 'solid-js'
import { useBackend, useEdits, useLibrary, usePins } from '../../app/services'
import { Thumb } from '../../media/Thumb/Thumb'
import { NO_CONDITION, describe, matcher } from '../../model/condition'
import { type Item, type Project, coverOf, coverTile, facesIn, newestMoved, thumbOf } from '../../model/library'
import type { SmartFolder } from '../../model/smartFolder'
import { PageBar } from '@patchouli/frame'
import { RenameDialog } from '../../shell/dialogs/RenameDialog'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { middleClick } from '../../shell/tabs/newTab'
import { Button, EmptyState, Icon, type MenuAction } from '@patchouli/ui'
import { SortButton } from '../../shell/band/SortButton'
import { Presence } from '@patchouli/motion'
import { Heading, useFacts } from '../collection/collection'
import { nextDue, taskCount } from '../project/due'
import { useRemoveProject } from '../project/remove'
import { screenIcon } from '../screen'
import { useRemoveSmartFolder } from '../smart/remove'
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

type Renaming = { kind: 'project'; name: string } | { kind: 'smart'; id: string; name: string }

/** コレクション。ピン留め・プロジェクトのカード・スマートフォルダの行の順に並べる。 */
export function CollectionsPage() {
  const page = usePage()
  const backend = useBackend()
  const { lib, screens, smartFolders } = useLibrary()
  const pins = usePins()
  const edits = useEdits()
  const overlay = useOverlay()
  const facts = useFacts()
  const removeProject = useRemoveProject()
  const removeSmartFolder = useRemoveSmartFolder()
  const [sortBy, setSortBy] = createSignal<ProjectSort>('moved')
  const [renaming, setRenaming] = createSignal<Renaming>()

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
      ],
    })

  const sorted = createMemo(() => {
    const l = lib()
    const key = new Map(
      l.projects.map((p) => {
        const items = l.inProject(p.name)
        if (sortBy() === 'count') return [p.name, -items.length]
        return [p.name, p.touched.startsWith('今日') ? 0 : newestMoved(items, 999)]
      }),
    )
    const k = (p: Project) => key.get(p.name) ?? 0
    return l.projects.toSorted(sortBy() === 'name' ? byName : (a, b) => k(a) - k(b) || byName(a, b))
  })
  // そのプロジェクトだけを出すピンがあるもの
  const pinnedNames = createMemo(
    () =>
      new Set(
        pins.list().flatMap((p) => (p.views.length === 1 && p.views[0]?.s === 'project' ? [p.views[0].name] : [])),
      ),
  )
  const pinned = () => sorted().filter((p) => pinnedNames().has(p.name))
  const others = () => sorted().filter((p) => !pinnedNames().has(p.name))
  // そのスマートフォルダだけを出すピンがあるもの
  const pinnedIds = createMemo(
    () =>
      new Set(pins.list().flatMap((p) => (p.views.length === 1 && p.views[0]?.s === 'smart' ? [p.views[0].id] : []))),
  )
  const pinnedSmart = () => smart().filter((x) => pinnedIds().has(x.folder.id))
  const otherSmart = () => smart().filter((x) => !pinnedIds().has(x.folder.id))
  const open = (name: string, newTab = false) => {
    page.open({ s: 'project', name }, { newTab })
  }
  const openMenu = (e: MouseEvent, name: string) => {
    e.preventDefault()
    const tools = screens().flatMap((s): MenuAction[] =>
      s.project
        ? [
            {
              label: s.project,
              icon: screenIcon(s),
              onSelect: () => page.open({ s: 'screen', plugin: s.plugin, id: s.id, project: name }),
            },
          ]
        : [],
    )
    overlay.menu({
      label: `プロジェクト「${name}」`,
      at: { x: e.clientX, y: e.clientY },
      items: [
        { label: '新しいタブで開く', icon: 'newTab', onSelect: () => open(name, true) },
        {
          label: 'サイドバーにピン留め',
          icon: 'pin',
          onSelect: () => pins.add({ s: 'project', name }),
        },
        {
          label: '名前を変更',
          icon: 'rename',
          disabled: !backend.renameProject,
          onSelect: () => setRenaming({ kind: 'project', name }),
        },
        ...(tools.length ? ['separator' as const, ...tools] : []),
        'separator',
        {
          label: '削除',
          icon: 'trash',
          danger: true,
          disabled: !backend.deleteProject,
          onSelect: () => void removeProject(name),
        },
      ],
    })
  }

  const grid = (list: () => Project[]) => (
    <div class={styles.grid} data-reflow>
      <For each={list()} keyed={(p) => p.name}>
        {(p) => <Card project={p()} onOpen={() => open(p().name)} onMenu={(e) => openMenu(e, p().name)} />}
      </For>
    </div>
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

  const total = () => lib().projects.length + smartFolders().length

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
            <Show when={pinned().length + pinnedSmart().length}>
              <Heading class={styles.heading} label="ピン留め" count={pinned().length + pinnedSmart().length} />
              <Show when={pinned().length}>{grid(pinned)}</Show>
              <Show when={pinnedSmart().length}>{rows(pinnedSmart)}</Show>
            </Show>
            <Show when={others().length}>
              <Heading class={styles.heading} label="プロジェクト" count={others().length} />
              {grid(others)}
            </Show>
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
              r.kind === 'smart' ? edits.renameSmartFolder(r.id, to) : edits.renameProject(r.name, to)
            }
            onClose={() => setRenaming(undefined)}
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
        <span class={[styles.srowCond, styles.ell]}>{describe(props.entry.folder.filter) || '条件なし'}</span>
      </span>
      <span class={styles.srowCount}>{props.entry.items.length} 件</span>
    </button>
  )
}

function Card(props: { project: Project; onOpen: () => void; onMenu: (e: MouseEvent) => void }) {
  const { lib } = useLibrary()
  const name = () => props.project.name
  const items = () => lib().inProject(name())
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
