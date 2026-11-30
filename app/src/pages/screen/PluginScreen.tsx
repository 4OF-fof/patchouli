import type { JSX } from '@solidjs/web'
import { Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js'
import type { Json, LibraryItem, OpFolder, OpenOptions, ScreenApi } from '../../../plugins/sdk'
import type { View } from '../../app/view'
import { useBackend, useLibrary, useNav, usePlugins } from '../../app/services'
import { PluginView } from '../../media/PluginView/PluginView'
import type { Item } from '../../model/library'
import { libraryItemOf } from '../../plugins/libraryItem'
import { NO_OWN } from '../../plugins/ops'
import { PageBar, PageSide } from '@patchouli/frame'
import { usePage } from '../../shell/page'
import { EmptyState } from '@patchouli/ui'
import { type ScreenView, screenOfView } from './view'
import styles from './PluginScreen.module.css'

/**
 * プラグインが追加した画面。描画はプラグインのスクリプトが行い、ライブラリの読み取りと移動の API を渡す。
 * folder は開いた拡張フォルダの ID、state は openFolder で渡された値、tools は帯にアプリが置く操作。
 */
export function PluginScreen(props: { view: ScreenView; folder?: string; state?: Json; tools?: JSX.Element }) {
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
  const folderOf = (id: string): OpFolder | undefined => {
    const f = folders().find((x) => x.id === id)
    if (f) return { id: f.id, name: f.name, type: f.type, mtime: f.mtime, assets: f.assets, cover: { ...f.cover } }
    const p = lib().projectBy.get(id)
    return p && { id: p.id, name: p.name, type: 'project', mtime: p.mtime, assets: true, cover: {} }
  }
  const api: ScreenApi = {
    ...own,
    ...plugins.pageOf(v.plugin, openView),
    entry: () => {
      const folder = props.folder ?? v.project
      const f = folder === undefined ? undefined : folderOf(folder)
      const state = props.folder === undefined ? v.state : props.state
      return {
        from: props.folder !== undefined ? 'folder' : (v.from ?? 'app'),
        items: (v.items ?? []).flatMap((id) => api.findItem(id) ?? []),
        ...(f && { folder: f }),
        ...(state !== undefined && { state }),
      }
    },
    onFoldersChange: (fn) => {
      foldersSubs.add(fn)
      return () => foldersSubs.delete(fn)
    },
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
    openProject: (id, opts) => {
      if (!lib().projectBy.has(id)) throw new Error(`ID「${id}」のプロジェクトが見つかりません`)
      openView({ s: 'project', id }, opts)
    },
    openGroup: (id, opts) => {
      if (!lib().groupBy.has(id)) throw new Error(`グループ「${id}」が見つかりません`)
      openView({ s: 'group', id }, opts)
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
