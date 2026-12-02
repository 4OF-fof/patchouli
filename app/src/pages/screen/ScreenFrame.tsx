import { type JSX, Portal } from '@solidjs/web'
import { Show, createEffect, createMemo, createSignal } from 'solid-js'
import type {
  Entry,
  ItemList,
  ItemListShow,
  Json,
  LibraryItem,
  OpFolder,
  OpenOptions,
  ScreenApi,
} from '../../../plugins/sdk'
import { useBackend, useLibrary, useNav, usePlugins } from '../../app/services'
import type { View } from '../../app/view'
import type { Item, Library } from '../../model/library'
import { libraryItemOf } from '../../plugins/libraryItem'
import { NO_OWN } from '../../plugins/ops'
import { usePage } from '../../shell/page'
import { PageBar } from '@patchouli/frame'
import { FilterToggle, ItemSort, ViewTools, createCollection } from '../collection/collection'
import { ScreenList, itemsOf } from './ScreenList'
import styles from './ScreenFrame.module.css'

export const opFolderOf = (lib: Library, id: string): OpFolder | undefined => {
  const f = lib.folderBy.get(id)
  return (
    f && {
      id: f.id,
      name: f.name,
      type: f.type,
      parent: f.parent,
      path: lib.folderPath(f.id).map((x) => x.name),
      count: lib.inPlace({ folder: f.id }).length,
    }
  )
}

/** プラグインが描く画面に渡す、帯の入れ物・本体が描く素材の一覧・フォルダの一覧の変更の知らせ。kind は一覧の表示の記録の名前。 */
export function createScreenParts(kind: string) {
  const { lib } = useLibrary()
  const band = { meta: document.createElement('span'), tools: document.createElement('span') }
  band.meta.className = styles.band
  band.tools.className = styles.band
  const el = document.createElement('div')
  el.className = styles.list
  const [shown, setShown] = createSignal<ItemListShow>()
  const listed = createMemo(() => {
    const p = shown()
    return p ? itemsOf(lib(), p) : []
  })
  const c = createCollection({ kind, items: listed, facets: ['kind', 'tag', 'age', 'state'] })
  const foldersSubs = new Set<() => void>()
  createEffect(
    () => lib().folders,
    () => {
      for (const fn of foldersSubs) fn()
    },
    { defer: true },
  )
  const list: ItemList = {
    el,
    show: (p) => setShown({ ...p, ...(p.tags && { tags: [...p.tags] }), ...(p.exts && { exts: [...p.exts] }) }),
  }
  return {
    band,
    list,
    onFoldersChange: (fn: () => void) => {
      foldersSubs.add(fn)
      return () => foldersSubs.delete(fn)
    },
    shown,
    listed,
    c,
  }
}

export type ScreenParts = ReturnType<typeof createScreenParts>

/** 画面を開いた経路と渡された値。items と folder は ID で持ち、entry で読むたびに今の項目とフォルダにする。 */
export interface ScreenEntry {
  from: Entry['from']
  items?: string[]
  folder?: string
  state?: Json
}

/** プラグインの画面に渡す API と、帯・素材の一覧の部品。 */
export function createScreen(plugin: string, from: ScreenEntry) {
  const { lib } = useLibrary()
  const backend = useBackend()
  const nav = useNav()
  const plugins = usePlugins()
  const page = usePage()
  const pins = createMemo(() => new Set(lib().pins))
  const itemOf = (it: Item): LibraryItem => libraryItemOf(it, lib(), pins())
  const items = createMemo(() => lib().items.map(itemOf))
  const subs = new Set<() => void>()
  createEffect(
    () => lib(),
    () => {
      for (const fn of subs) fn()
    },
    { defer: true },
  )
  const need = (id: string) => {
    const it = lib().byId.get(id)
    if (!it) throw new Error(`項目「${id}」が見つかりません`)
    return it
  }
  const openView = (to: View, opts?: OpenOptions) => (opts?.peek ? nav.peekOpen(to) : page.open(to, opts))
  const parts = createScreenParts(`screen:${plugin}`)
  const api: ScreenApi = {
    ...(backend.ownApi?.(plugin) ?? NO_OWN),
    ...plugins.pageOf(plugin, openView),
    entry: () => {
      const f = from.folder === undefined ? undefined : opFolderOf(lib(), from.folder)
      return {
        from: from.from,
        items: (from.items ?? []).flatMap((id) => api.findItem(id) ?? []),
        ...(f && { folder: f }),
        ...(from.state !== undefined && { state: from.state }),
      }
    },
    onFoldersChange: parts.onFoldersChange,
    libraryItems: () => items(),
    findItem: (id) => {
      const it = lib().byId.get(id)
      return it && itemOf(it)
    },
    onItemsChange: (fn) => {
      subs.add(fn)
      return () => subs.delete(fn)
    },
    open: (id, opts) => {
      const it = need(id)
      if (opts?.peek) return nav.peekItem(it.id)
      const to = nav.itemView(it.id)
      if (to) page.open(to, opts)
    },
    openTag: (tag, opts) => openView({ s: 'tag', tag }, opts),
    band: parts.band,
    list: parts.list,
  }
  return { api, parts }
}

/** プラグインが描く画面の枠。帯に tools と一覧の操作を置く。view には、画面の残りを埋める class を渡す。 */
export function ScreenFrame(props: {
  parts: ScreenParts
  label: string
  tools?: JSX.Element
  view: (fill: string) => JSX.Element
}) {
  const p = props.parts
  return (
    <section class={styles.root} aria-label={props.label}>
      <PageBar meta={p.band.meta}>
        {props.tools}
        {p.band.tools}
        <Show when={p.shown()}>
          <ViewTools c={p.c} />
          <ItemSort c={p.c} />
          <FilterToggle c={p.c} />
        </Show>
      </PageBar>
      <Show when={p.shown()}>
        {(s) => (
          <Portal mount={p.list.el}>
            <ScreenList show={s()} all={p.listed()} c={p.c} />
          </Portal>
        )}
      </Show>
      {props.view(styles.fill)}
    </section>
  )
}
