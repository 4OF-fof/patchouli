import { For, Show, createEffect, createMemo, createSignal, flush } from 'solid-js'
import { useBackend, useEdits, useLibrary, useNav, usePlugins } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { type CoverPart, type Item, type Project, facesOf, newCardId, thumbOf } from '../../model/library'
import { useActions } from '../../shell/actions'
import { PageBar } from '../../shell/band/PageBar'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { Button } from '../../ui/Button/Button'
import { IconButton } from '../../ui/Button/IconButton'
import { EmptyState } from '../../ui/EmptyState/EmptyState'
import { Icon } from '../../ui/Icon/Icon'
import { ariaBool } from '../../ui/aria'
import {
  FilterChips,
  FilterSide,
  FilterToggle,
  NoMatch,
  PinnedGrids,
  ViewTools,
  createCollection,
  focusedIn,
  splitPinned,
} from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import { InfoPopover } from '../collection/InfoPopover'
import { createInfo } from '../collection/info'
import { Tabs } from '../collection/Tabs'
import { NameField } from '../item/fields'
import { Cover } from './Cover'
import { nextDue } from './due'
import type { ProjectView } from '.'
import shared from '../collection/Collection.module.css'
import head from '../collection/Head.module.css'
import styles from './ProjectPage.module.css'

/** タブの値。all はプロジェクトのすべての項目、none はグループに入っていない項目、ほかはグループの id */
const ALL = 'all'
const NONE = 'none'

/** プロジェクト。見出しの下に概要のカードを並べ、グループのタブで項目を切り替える。 */
export function ProjectPage(props: { view: ProjectView }) {
  const { lib } = useLibrary()
  const p = () => lib().projectBy.get(props.view.name)
  return <Show when={p()}>{(pr) => <Body project={pr()} editing={!!props.view.editing} />}</Show>
}

function Body(props: { project: Project; editing: boolean }) {
  const page = usePage()
  const backend = useBackend()
  const { lib, pinnedProjects } = useLibrary()
  const nav = useNav()
  const edits = useEdits()
  const plugins = usePlugins()
  const overlay = useOverlay()
  const name = () => props.project.name
  const all = () => lib().inProject(name())
  const c = createCollection({ kind: 'project', items: all, facets: ['kinds', 'tags', 'ages'] })
  const [shown, setShown] = createSignal(ALL)
  const [editing, setEditing] = createSignal(props.editing)

  let scroll!: HTMLDivElement
  let title: HTMLInputElement | undefined

  const here = () => ({ project: name(), group: null })
  const groups = createMemo(() =>
    lib()
      .groupsIn(here())
      .toSorted((a, b) => a.name.localeCompare(b.name, 'ja')),
  )
  const group = () => lib().groupBy.get(shown())
  // グループを消したときなど、選んだタブがなくなったら「すべて」に戻す
  createEffect(group, (g) => {
    if (shown() !== ALL && shown() !== NONE && !g) setShown(ALL)
  })
  const loose = () => lib().inPlace(here())
  const tabs = () => [
    { key: ALL, label: 'すべて', count: all().length },
    ...groups().map((g) => ({ key: g.id, label: g.name, count: lib().inGroup(g.id).length })),
    // グループがなければ「すべて」と同じになるため出さない
    ...(groups().length ? [{ key: NONE, label: '未分類', count: loose().length }] : []),
  ]
  const items = createMemo(() => {
    const s = shown()
    const g = group()
    if (s === ALL) return c.arrange(all())
    if (s === NONE) return c.arrange(loose())
    if (!g) return []
    return c.arrange(c.narrowed() ? lib().inGroup(g.id) : lib().inPlace({ project: name(), group: g.id }))
  })
  const folders = createMemo(() => {
    const g = group()
    return g && !c.narrowed()
      ? lib()
          .groupsIn({ project: name(), group: g.id })
          .toSorted((a, b) => a.name.localeCompare(b.name, 'ja'))
      : []
  })
  const split = createMemo(() => splitPinned(items(), lib().pins))
  const order = createMemo(() => [...split().pinned, ...split().rest].map((it) => it.id))
  const meta = () => `${c.narrowed() ? `${all().filter(c.match()).length} / ${all().length}` : all().length} 件`

  const cover = () => props.project.cover
  const save = (next: CoverPart[]) => edits.saveProjectCover(name(), next)
  const desc = () => cover().find((x) => x.type === 'desc')
  const descText = () => {
    const d = desc()
    return d?.type === 'desc' ? d.text : ''
  }
  const setDesc = (text: string) => {
    const d = desc()
    const t = text.trim()
    if (d) save(t ? cover().map((x) => (x.id === d.id ? { ...d, text: t } : x)) : cover().filter((x) => x !== d))
    else if (t) save([{ id: newCardId(), type: 'desc', text: t }, ...cover()])
  }
  const due = () => nextDue(lib(), cover())

  const rename = () => {
    title?.focus()
    title?.select()
  }
  const pinned = () => pinnedProjects().includes(name())
  const remove = async () => {
    const n = name()
    const ok = await overlay.confirm({
      title: `プロジェクト「${n}」を削除しますか？`,
      description: `中の項目（${all().length} 件）とフォルダは所属なしに移動し、概要はごみ箱に移動します。`,
      confirmLabel: '削除',
      danger: true,
    })
    if (ok) edits.deleteProject(n)
  }
  const openMenu = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    overlay.menu({
      label: 'その他',
      anchor: e.currentTarget,
      items: [
        {
          label: 'サイドバーの先頭にピン留め',
          icon: 'pin',
          checked: pinned(),
          onSelect: () => edits.toggleProjectPin(name()),
        },
        { label: '名前を変更', icon: 'rename', keys: 'F2', disabled: !backend.renameProject, onSelect: rename },
        'separator',
        { label: '削除', icon: 'trash', danger: true, disabled: !backend.deleteProject, onSelect: () => void remove() },
      ],
    })
  const addGroup = async () => {
    const g = await edits.createGroup(here())
    if (g) setShown(g.id)
  }

  const open = (it: Item) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v)
  }
  const info = createInfo()
  useActions(() => [
    { id: 'info', label: '情報を表示 / 非表示', keys: 'I', run: () => info.toggle(focusedIn(scroll)) },
    { id: 'rename', label: '名前を変更', keys: 'F2', enabled: () => !!backend.renameProject, run: rename },
    { id: 'edit', label: '概要を編集', run: () => setEditing(!editing()) },
  ])
  // 作ったばかりのプロジェクトは、名前を入力できるようにして開く
  createEffect(
    () => props.editing,
    (on) => {
      if (!on) return
      flush()
      rename()
    },
  )

  return (
    <div class={shared.root}>
      <PageBar meta={meta()}>
        <Button
          size="sm"
          variant="quiet"
          icon="rename"
          aria-pressed={ariaBool(editing())}
          onClick={() => setEditing(!editing())}
        >
          {editing() ? '編集を完了' : '概要を編集'}
        </Button>
        <ViewTools c={c} />
        <FilterToggle c={c} />
        <IconButton icon="more" label="その他" aria-haspopup="menu" onClick={openMenu} />
      </PageBar>
      <div ref={scroll} class={shared.main}>
        <header class={head.head}>
          <h1 class={head.title}>
            <NameField
              class={head.name}
              value={name()}
              onChange={(to) => edits.renameProject(name(), to)}
              ref={(el) => (title = el)}
            />
          </h1>
          <Show when={editing()} fallback={<Show when={descText()}>{(t) => <p class={head.desc}>{t()}</p>}</Show>}>
            <textarea
              class={head.descEdit}
              aria-label="説明"
              placeholder="説明を入力"
              rows={2}
              value={descText()}
              onChange={(e) => setDesc(e.currentTarget.value)}
            />
          </Show>
          <Show when={due()}>
            {(d) => (
              <span class={styles.due}>
                <Icon name="calendar" size={14} />
                {d().label}
                <span class={styles.left} data-late={d().late || undefined}>
                  {d().left}
                </span>
              </span>
            )}
          </Show>
          <Cover
            lib={lib()}
            name={name()}
            cover={cover()}
            items={all()}
            editing={editing()}
            cards={plugins.cardHost()}
            onSave={save}
          />
          <Tabs class={head.tabs} label="グループ" tabs={tabs()} value={shown()} onChange={setShown}>
            <Show when={backend.createGroup}>
              <IconButton icon="plus" label="グループを追加" onClick={() => void addGroup()} />
            </Show>
          </Tabs>
        </header>
        <SelectArea class={shared.content} order={order}>
          <FilterChips c={c} />
          <Show
            when={all().length}
            fallback={<EmptyState class={shared.empty} icon="project" text="まだ項目がありません" />}
          >
            <Show when={folders().length || items().length} fallback={<NoMatch c={c} />}>
              <Show when={folders().length}>
                <section class={shared.folders} aria-label="フォルダ">
                  <For each={folders()}>
                    {(g) => (
                      <FolderCard
                        name={g.name}
                        count={lib().inGroup(g.id).length}
                        faces={facesOf(lib(), g.id).map((it) => thumbOf(it, 'S'))}
                        size={c.size()}
                        onOpen={() => page.open({ s: 'group', id: g.id })}
                      />
                    )}
                  </For>
                </section>
              </Show>
              <Show when={items().length}>
                <PinnedGrids
                  c={c}
                  pinned={split().pinned}
                  rest={split().rest}
                  scroll={() => scroll}
                  info={info}
                  onOpen={open}
                />
              </Show>
            </Show>
          </Show>
        </SelectArea>
      </div>
      <FilterSide c={c} />
      <InfoPopover info={info} scope={() => scroll} onOpen={open} />
    </div>
  )
}
