import { Show, createEffect, createMemo } from 'solid-js'
import type { LibraryItem, OpenOptions, ScreenApi } from '../../../plugins/sdk'
import type { View } from '../../app/view'
import { useBackend, useLibrary, useNav, usePlugins } from '../../app/services'
import { PluginView } from '../../media/PluginView/PluginView'
import type { Item } from '../../model/library'
import { libraryItemOf } from '../../plugins/libraryItem'
import { NO_OWN } from '../../plugins/ops'
import { usePage } from '../../shell/page'
import { EmptyState } from '@patchouli/ui'
import { ScreenFrame, createScreenParts, opFolderOf } from './ScreenFrame'
import { type ScreenView, screenOfView } from './view'
import styles from './PluginScreen.module.css'

/** プラグインが追加した画面。描画はプラグインのスクリプトが行い、ライブラリの読み取りと移動の API を渡す。 */
export function PluginScreen(props: { view: ScreenView }) {
  const { lib, screens } = useLibrary()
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
  const own = backend.ownApi?.(v.plugin) ?? NO_OWN
  const parts = createScreenParts(`screen:${v.plugin}`)
  const api: ScreenApi = {
    ...own,
    ...plugins.pageOf(v.plugin, openView),
    entry: () => {
      const f = v.folder === undefined ? undefined : opFolderOf(lib(), v.folder)
      return {
        from: v.from ?? 'app',
        items: (v.items ?? []).flatMap((id) => api.findItem(id) ?? []),
        ...(f && { folder: f }),
        ...(v.state !== undefined && { state: v.state }),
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
  return (
    <ScreenFrame
      parts={parts}
      label={info()?.label ?? '画面'}
      view={(fill) => (
        <Show
          when={url()}
          fallback={
            <EmptyState
              class={`${fill} ${styles.none}`}
              icon="plugin"
              text="この画面を追加したプラグインが有効ではありません"
            />
          }
        >
          {(u) => <PluginView url={u()} api={api} screen={v.id} class={fill} />}
        </Show>
      )}
    />
  )
}
