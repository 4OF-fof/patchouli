import { For, Show, createEffect, createMemo, createSignal } from 'solid-js'
import { useBackend, useEdits, useLibrary, useNav, usePins, usePlugins } from '../../app/services'
import { SelectArea } from '../../media/Selection/Selection'
import { folderScreen } from '../../model/folder'
import { type CoverPart, type Item, type Project, facesOf, newCardId, thumbOf } from '../../model/library'
import { useActions } from '../../shell/actions'
import { PageBar, useTabShown } from '@patchouli/frame'
import { useOverlay } from '../../shell/overlay'
import { usePage } from '../../shell/page'
import { Button, EmptyState, IconButton, ariaBool } from '@patchouli/ui'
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
  splitPinned,
} from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import { MissingNotice } from '../folder/MissingNotice'
import { NameField } from '../item/fields'
import { Cover } from './Cover'
import { useRemoveProject } from './remove'
import type { ProjectView } from '.'
import shared from '../collection/Collection.module.css'
import head from '../collection/Head.module.css'

/** プロジェクト。見出しの下に概要のカードを並べ、その下にグループのカードと直下の項目を並べる。 */
export function ProjectPage(props: { view: ProjectView }) {
  const { lib } = useLibrary()
  const p = () => lib().projectBy.get(props.view.id)
  return <Show when={p()}>{(pr) => <Body project={pr()} editing={!!props.view.editing} />}</Show>
}

function Body(props: { project: Project; editing: boolean }) {
  const page = usePage()
  const backend = useBackend()
  const { lib, screens } = useLibrary()
  const pins = usePins()
  const nav = useNav()
  const edits = useEdits()
  const plugins = usePlugins()
  const overlay = useOverlay()
  const shown = useTabShown()
  const id = () => props.project.id
  const name = () => props.project.name
  const type = () => props.project.type
  const screen = () => {
    const t = type()
    return t === undefined ? undefined : folderScreen(screens(), t)
  }
  const all = () => lib().inProject(id())
  const c = createCollection({ kind: 'project', items: all, facets: ['kind', 'tag', 'age', 'state'] })
  const [flat, setFlat] = createSignal(false)
  const [editing, setEditing] = createSignal(props.editing)

  let scroll!: HTMLDivElement
  let title: HTMLInputElement | undefined

  const here = () => ({ project: id(), group: null })
  // 絞り込んでいるときは、グループの中まで探す
  const deep = () => flat() || c.narrowed()
  const items = createMemo(() => c.arrange(deep() ? all() : lib().inPlace(here())))
  const folders = createMemo(() =>
    deep()
      ? []
      : lib()
          .groupsIn(here())
          .toSorted((a, b) => a.name.localeCompare(b.name, 'ja')),
  )
  const split = createMemo(() => splitPinned(items(), lib().pins))
  const order = createMemo(() => [...split().pinned, ...split().rest].map((it) => it.id))
  const meta = () => (c.narrowed() ? undefined : `${all().length} 件`)

  const cover = () => props.project.cover
  const save = (next: CoverPart[]) => edits.saveProjectCover(id(), next)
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

  const rename = () => {
    title?.focus()
    title?.select()
  }
  const removeProject = useRemoveProject()
  const remove = () => removeProject(id())
  const openMenu = (e: MouseEvent & { currentTarget: HTMLElement }) =>
    overlay.menu({
      label: 'その他',
      anchor: e.currentTarget,
      items: [
        {
          label: 'サイドバーにピン留め',
          icon: 'pin',
          onSelect: () => pins.add({ s: 'project', id: id() }),
        },
        { label: '名前を変更', icon: 'rename', keys: 'F2', disabled: !backend.renameProject, onSelect: rename },
        {
          label: 'グループを作成',
          icon: 'plus',
          disabled: !backend.createGroup,
          onSelect: () => void edits.createGroup(here()),
        },
        'separator',
        { label: '削除', icon: 'trash', danger: true, disabled: !backend.deleteProject, onSelect: () => void remove() },
      ],
    })
  const open = (it: Item) => {
    const v = nav.itemView(it.id, order())
    if (v) page.open(v)
  }
  useActions(() => [
    { id: 'rename', label: '名前を変更', keys: 'F2', enabled: () => !!backend.renameProject, run: rename },
    { id: 'edit', label: '概要を編集', run: () => setEditing(!editing()) },
  ])
  // 作ったばかりのプロジェクトは、名前を入力できるようにして開く。新しいタブは少し遅れて見えるようになり、見えるまではフォーカスできない
  let fresh = true
  createEffect(
    () => props.editing && shown(),
    (on) => {
      if (!on || !fresh) return
      fresh = false
      rename()
    },
  )

  return (
    <div class={shared.root}>
      <PageBar meta={meta()}>
        <Show when={screen()}>
          {(s) => (
            <Button variant="quiet" icon="plugin" onClick={() => page.open({ s: 'folder', id: id() })}>
              {s().label}を開く
            </Button>
          )}
        </Show>
        <Button variant="quiet" icon="rename" aria-pressed={ariaBool(editing())} onClick={() => setEditing(!editing())}>
          {editing() ? '編集を完了' : '概要を編集'}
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
        <IconButton icon="more" label="その他" aria-haspopup="menu" onClick={openMenu} />
      </PageBar>
      <div ref={scroll} class={shared.main}>
        <header class={head.head}>
          <h1 class={head.title}>
            <NameField
              class={head.name}
              value={name()}
              onChange={(to) => edits.renameProject(id(), to)}
              ref={(el) => (title = el)}
            />
          </h1>
          <Show when={editing()} fallback={<Show when={descText()}>{(t) => <p class={head.desc}>{t()}</p>}</Show>}>
            <textarea
              class={head.descEdit}
              aria-label="説明"
              placeholder="説明を入力"
              value={descText()}
              onChange={(e) => setDesc(e.currentTarget.value)}
            />
          </Show>
          <Cover
            lib={lib()}
            project={id()}
            cover={cover()}
            items={all()}
            editing={editing()}
            cards={plugins.cardHost()}
            onSave={save}
          />
        </header>
        <SelectArea class={shared.content} order={order}>
          <Show when={!screen() && type()}>
            {(t) => <MissingNotice type={t()} detail="中の素材を扱うことだけができます。" />}
          </Show>
          <FilterChips c={c} shown={all().filter(c.match()).length} total={all().length} />
          <Show
            when={all().length || folders().length}
            fallback={<EmptyState class={shared.empty} icon="project" text="まだ項目がありません" />}
          >
            <Show when={folders().length || items().length} fallback={<NoMatch c={c} />}>
              <Show when={folders().length}>
                <FolderSection label="グループ" count={folders().length}>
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
    </div>
  )
}
