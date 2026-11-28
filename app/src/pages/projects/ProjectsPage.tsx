import { For, Show, createMemo, createSignal } from 'solid-js'
import { useBackend, useEdits, useLibrary } from '../../app/services'
import { Thumb } from '../../media/Thumb/Thumb'
import { type Project, coverOf, coverTile, newestMoved } from '../../model/library'
import { PageBar } from '../../shell/band/PageBar'
import { RenameDialog } from '../../shell/dialogs/RenameDialog'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { middleClick } from '../../shell/tabs/newTab'
import { Button } from '../../ui/Button/Button'
import { SortButton } from '../../shell/band/SortButton'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { Icon } from '../../ui/Icon/Icon'
import type { MenuAction } from '../../ui/Menu/Menu'
import { Presence } from '../../ui/Presence/Presence'
import { Heading } from '../collection/collection'
import { nextDue, taskCount } from '../project/due'
import { useRemoveProject } from '../project/remove'
import { screenIcon } from '../screen'
import shared from '../collection/Collection.module.css'
import styles from './ProjectsPage.module.css'

type ProjectSort = 'moved' | 'name' | 'count'

const SORTS: { value: ProjectSort; label: string }[] = [
  { value: 'moved', label: '更新順' },
  { value: 'name', label: '名前順' },
  { value: 'count', label: '件数順' },
]

const byName = (a: Project, b: Project) => a.name.localeCompare(b.name, 'ja')

/** プロジェクト一覧。ピン留めとその他に分けてカードを並べる。 */
export function ProjectsPage() {
  const page = usePage()
  const backend = useBackend()
  const { lib, pinnedProjects, screens } = useLibrary()
  const edits = useEdits()
  const overlay = useOverlay()
  const removeProject = useRemoveProject()
  const [sortBy, setSortBy] = createSignal<ProjectSort>('moved')
  const [renaming, setRenaming] = createSignal<string>()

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
  const pinned = () => sorted().filter((p) => pinnedProjects().includes(p.name))
  const others = () => sorted().filter((p) => !pinnedProjects().includes(p.name))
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
          checked: pinnedProjects().includes(name),
          onSelect: () => edits.toggleProjectPin(name),
        },
        { label: '名前を変更', icon: 'rename', disabled: !backend.renameProject, onSelect: () => setRenaming(name) },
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

  return (
    <div class={shared.root}>
      <PageBar meta={`${lib().projects.length} 件`}>
        <Button variant="quiet" icon="plus" onClick={() => void edits.createProject()}>
          プロジェクトを作成
        </Button>
        <SortButton options={SORTS} value={sortBy()} onChange={setSortBy} />
      </PageBar>
      <div class={shared.main}>
        <div class={styles.content}>
          <Show
            when={lib().projects.length}
            fallback={<EmptyState class={shared.empty} icon="project" text="まだプロジェクトがありません" />}
          >
            <Show when={pinned().length} fallback={grid(others)}>
              <Heading class={styles.heading} label="ピン留め" count={pinned().length} />
              {grid(pinned)}
              <Show when={others().length}>
                <Heading class={styles.heading} label="その他" count={others().length} />
                {grid(others)}
              </Show>
            </Show>
          </Show>
        </div>
      </div>
      <Presence when={renaming()} keyed>
        {(name) => (
          <RenameDialog
            name={name}
            onRename={(to) => edits.renameProject(name, to)}
            onClose={() => setRenaming(undefined)}
          />
        )}
      </Presence>
    </div>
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
