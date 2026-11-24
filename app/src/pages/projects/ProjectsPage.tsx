import { For, Show, createMemo, createSignal } from 'solid-js'
import { useEdits, useLibrary } from '../../app/services'
import { Thumb } from '../../media/Thumb/Thumb'
import { type Project, coverOf, coverTile, newestMoved } from '../../model/library'
import { PageBar } from '../../shell/band/PageBar'
import { usePage } from '../../shell/page'
import { middleClick } from '../../shell/tabs/newTab'
import { Button } from '../../ui/Button/Button'
import { SortButton } from '../../shell/band/SortButton'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { Icon } from '../../ui/Icon/Icon'
import { Popover } from '../../ui/Popover/Popover'
import { type Info, createInfo } from '../collection/info'
import { Check } from '../project/Cover'
import { dayLabel, nextDue, taskCount } from '../project/due'
import shared from '../collection/Collection.module.css'
import styles from './ProjectsPage.module.css'

type ProjectSort = 'moved' | 'name' | 'count'

const SORTS: { value: ProjectSort; label: string }[] = [
  { value: 'moved', label: '更新順' },
  { value: 'name', label: '名前順' },
  { value: 'count', label: '件数順' },
]

const byName = (a: Project, b: Project) => a.name.localeCompare(b.name, 'ja')

/** プロジェクト一覧。ピン留めとそのほかに分けてカードを並べる。 */
export function ProjectsPage() {
  const page = usePage()
  const { lib, pinnedProjects } = useLibrary()
  const edits = useEdits()
  const [sortBy, setSortBy] = createSignal<ProjectSort>('moved')
  const info = createInfo()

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
    info.close()
    page.open({ s: 'project', name }, { newTab })
  }

  const grid = (list: Project[]) => (
    <div class={styles.grid}>
      <For each={list}>{(p) => <Card project={p} info={info} onOpen={() => open(p.name)} />}</For>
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
            <Show when={pinned().length} fallback={grid(others())}>
              <Heading label="ピン留め" count={pinned().length} />
              {grid(pinned())}
              <Show when={others().length}>
                <Heading label="そのほか" count={others().length} />
                {grid(others())}
              </Show>
            </Show>
          </Show>
        </div>
      </div>
      <Peek info={info} onOpen={open} />
    </div>
  )
}

function Heading(props: { label: string; count: number }) {
  return (
    <div class={styles.heading}>
      <span class={styles.rule} aria-hidden="true" />
      <h2 class={styles.title}>
        {props.label}
        <span class={styles.count}>{props.count}</span>
      </h2>
      <span class={styles.rule} aria-hidden="true" />
    </div>
  )
}

function Card(props: { project: Project; info: Info; onOpen: () => void }) {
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
      onPointerEnter={(e) => props.info.enter({ id: name(), anchor: e.currentTarget })}
      onPointerLeave={(e) => props.info.exit(name(), e.currentTarget)}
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

/** カードに重ねる、グループと次のタスク。 */
function Peek(props: { info: Info; onOpen: (name: string, newTab?: boolean) => void }) {
  const { lib } = useLibrary()
  const project = () => lib().projectBy.get(props.info.target()?.id ?? '')
  const groups = () => {
    const p = project()
    return p
      ? lib()
          .groupsIn({ project: p.name, group: null })
          .map((g) => ({ g, n: lib().inGroup(g.id).length }))
          .toSorted((a, b) => b.n - a.n || a.g.name.localeCompare(b.g.name, 'ja'))
      : []
  }
  const todos = () => project()?.cover.flatMap((c) => (c.type === 'todo' ? [c] : [])) ?? []
  const next = () =>
    todos()
      .flatMap((c) => c.items.map((x, i) => ({ part: c, x, i })))
      .filter((t) => !t.x.done)
      .toSorted((a, b) => (a.x.due ?? '9999').localeCompare(b.x.due ?? '9999'))
      .slice(0, 3)
  const count = () => taskCount(project()?.cover ?? [])
  const shown = () => !!project() && (groups().length > 0 || !!count()?.total)
  const edits = useEdits()
  const done = (t: ReturnType<typeof next>[number]) => {
    const p = project()
    if (!p) return
    const part = { ...t.part, items: t.part.items.map((y, k) => (k === t.i ? { ...y, done: true } : y)) }
    edits.saveProjectCover(
      p.name,
      p.cover.map((c) => (c.id === part.id ? part : c)),
    )
  }
  return (
    <Popover
      open={shown()}
      onClose={props.info.close}
      anchor={props.info.target()?.anchor}
      side="right"
      align="start"
      gap={8}
      mode="manual"
      role="dialog"
      aria-label={`「${project()?.name ?? ''}」の情報`}
      class={styles.peek}
      onPointerEnter={() => props.info.stay()}
      onPointerLeave={(e) => props.info.leave(e.currentTarget)}
      onPointerDown={() => props.info.hold()}
    >
      <Show when={groups().length}>
        <section class={styles.part}>
          <h3 class={styles.label}>グループ</h3>
          <div class={styles.groups}>
            <For each={groups()}>
              {(x) => (
                <span class={styles.group}>
                  {x.g.name}
                  <span class={styles.faint}>{x.n}</span>
                </span>
              )}
            </For>
          </div>
        </section>
      </Show>
      <Show when={next().length}>
        <section class={styles.part}>
          <h3 class={styles.label}>次のタスク</h3>
          <For each={next()}>
            {(t) => (
              <div class={styles.task}>
                <Check checked={false} label={t.x.t} onChange={() => done(t)} />
                <span class={styles.text}>{t.x.t}</span>
                <Show when={t.x.due}>{(d) => <span class={styles.faint}>{dayLabel(d())}</span>}</Show>
              </div>
            )}
          </For>
        </section>
      </Show>
      <div class={styles.foot}>
        <span class={styles.grow}>
          <Show when={count()?.total} fallback={`${lib().inProject(project()?.name ?? '').length} 件`}>
            完了 {count()!.done} 件・未完了 {count()!.total - count()!.done} 件
          </Show>
        </span>
        <button type="button" class={styles.link} onClick={() => props.onOpen(project()!.name, true)}>
          新しいタブで開く
        </button>
      </div>
    </Popover>
  )
}
