import type { JSX } from '@solidjs/web'
import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import type { LibraryItem, OpenOptions, ScreenApi } from '../../../plugins/sdk'
import type { View } from '../../app/view'
import { useBackend, useLibrary, useNav, usePlugins } from '../../app/services'
import { PluginView } from '../../media/PluginView/PluginView'
import type { Item } from '../../model/library'
import { libraryItemOf, projectRef } from '../../plugins/libraryItem'
import { NO_OWN } from '../../plugins/ops'
import { PageBar, PageSide } from '@patchouli/frame'
import { usePage } from '../../shell/page'
import { EmptyState } from '@patchouli/ui'
import { type ScreenView, screenOfView } from './view'
import styles from './PluginScreen.module.css'

/** プラグインが追加した画面。描画はプラグインのスクリプトが行い、ライブラリの読み取りと移動の API を渡す。folder は開いた拡張フォルダの ID、tools は帯にアプリが置く操作。 */
export function PluginScreen(props: { view: ScreenView; folder?: string; tools?: JSX.Element }) {
  const { lib, screens, folders } = useLibrary()
  const backend = useBackend()
  const nav = useNav()
  const plugins = usePlugins()
  const page = usePage()
  const v = props.view
  const info = () => screenOfView(screens(), v)
  const url = () => {
    const s = info()
    return s && backend.uiUrl?.(s)
  }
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
  const openView = (to: View, opts?: OpenOptions) => (opts?.peek ? nav.setPeekView(to) : page.open(to, opts))
  const folderSubs = new Set<() => void>()
  onCleanup(
    backend.onFolderFiles?.((ids) => {
      if (props.folder && ids.includes(props.folder)) for (const fn of folderSubs) fn()
    }) ?? (() => {}),
  )
  const foldersSubs = new Set<() => void>()
  createEffect(
    () => folders(),
    () => {
      for (const fn of foldersSubs) fn()
    },
    { defer: true },
  )
  const own = backend.ownApi?.(v.plugin) ?? NO_OWN
  const band = { meta: document.createElement('span'), tools: document.createElement('span') }
  band.meta.className = styles.band
  band.tools.className = styles.band
  const side = document.createElement('div')
  side.className = styles.side
  const [sided, setSided] = createSignal(false)
  const watchSide = new MutationObserver(() => setSided(side.childElementCount > 0))
  watchSide.observe(side, { childList: true })
  onCleanup(() => watchSide.disconnect())
  const api: ScreenApi = {
    ...own,
    ...plugins.pageOf(v.plugin),
    targets: () => (v.targets ?? []).flatMap((id) => api.item(id) ?? []),
    project: () => projectRef(lib(), v.project ?? null) ?? undefined,
    folder: () => {
      const f = props.folder === undefined ? undefined : folders().find((x) => x.id === props.folder)
      return f && { id: f.id, name: f.name, type: f.type, mtime: f.mtime, assets: f.assets }
    },
    onFolderChange: (fn) => {
      folderSubs.add(fn)
      return () => folderSubs.delete(fn)
    },
    onFoldersChange: (fn) => {
      foldersSubs.add(fn)
      return () => foldersSubs.delete(fn)
    },
    state: () => v.state,
    libraryItems: () => items(),
    item: (id) => {
      const it = lib().byId.get(id)
      return it && itemOf(it)
    },
    onChange: (fn) => {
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
    openProject: (id, opts) => {
      if (!lib().projectBy.has(id)) throw new Error(`ID「${id}」のプロジェクトが見つかりません`)
      openView({ s: 'project', id }, opts)
    },
    openGroup: (id, opts) => {
      if (!lib().groupBy.has(id)) throw new Error(`グループ「${id}」が見つかりません`)
      openView({ s: 'group', id }, opts)
    },
    openFolder: (id, opts) => {
      if (!folders().some((f) => f.id === id)) throw new Error(`ID「${id}」の拡張フォルダが見つかりません`)
      openView({ s: 'folder', id }, opts)
    },
    band,
    side,
  }
  return (
    <section class={styles.root} aria-label={info()?.label ?? '画面'}>
      <PageBar meta={band.meta}>
        {props.tools}
        {band.tools}
      </PageBar>
      <Show when={sided()}>
        <PageSide>{side}</PageSide>
      </Show>
      <Show
        when={url()}
        fallback={
          <EmptyState class={styles.none} icon="plugin" text="この画面を追加したプラグインが有効ではありません" />
        }
      >
        {(u) => <PluginView url={u()} api={api} screen={v.id} class={styles.view} />}
      </Show>
    </section>
  )
}
