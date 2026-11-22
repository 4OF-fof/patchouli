import { Show, createEffect, createMemo, on } from 'solid-js'
import type { LibraryItem, OpenOptions, OwnApi, ScreenApi } from '../../../plugins/sdk'
import { NoneText } from '../../components/base/NoneText/NoneText'
import { PluginView } from '../../components/media/PluginView/PluginView'
import type { Item, Library } from '../../model/library'
import shared from '../screen.module.css'
import styles from './PluginScreen.module.css'
import { libraryItemOf } from './libraryItem'

export interface PluginScreenProps {
  lib: Library
  /** 画面を描くスクリプトの URL。ないときは、プラグインが有効でないことを出す。 */
  url?: string
  /** plugin.json の screens の id。 */
  screen: string
  /** 右クリックメニューから開いたときに選んでいたものの ID。 */
  targets: string[]
  label: string
  own: OwnApi
  onOpen: (id: string, opts?: OpenOptions) => void
  onOpenTag: (tag: string, opts?: OpenOptions) => void
  onOpenProject: (name: string, opts?: OpenOptions) => void
}

export function PluginScreen(props: PluginScreenProps) {
  const pins = createMemo(() => new Set(props.lib.pins))
  const itemOf = (it: Item): LibraryItem => libraryItemOf(it, pins())
  const items = createMemo(() => props.lib.items.map(itemOf))
  const subs = new Set<() => void>()
  createEffect(
    on(
      () => props.lib,
      () => {
        for (const fn of subs) fn()
      },
      { defer: true },
    ),
  )
  const need = (id: string) => {
    const it = props.lib.byId.get(id)
    if (!it) throw new Error(`項目「${id}」が見つかりません`)
    return it
  }
  const api: ScreenApi = {
    ...props.own,
    targets: () => props.targets.flatMap((id) => api.item(id) ?? []),
    items: Object.assign(() => items(), props.own.items),
    item: (id) => {
      const it = props.lib.byId.get(id)
      return it && itemOf(it)
    },
    onChange: (fn) => {
      subs.add(fn)
      return () => subs.delete(fn)
    },
    open: (id, opts) => props.onOpen(need(id).id, opts),
    openTag: (tag, opts) => props.onOpenTag(tag, opts),
    openProject: (name, opts) => {
      if (!props.lib.projectBy.has(name)) throw new Error(`プロジェクト「${name}」が見つかりません`)
      props.onOpenProject(name, opts)
    },
  }
  return (
    <section class={shared.screen} aria-label={props.label}>
      <Show
        when={props.url}
        fallback={
          <div class={styles.none}>
            <NoneText>この画面を追加したプラグインが有効ではありません</NoneText>
          </div>
        }
      >
        {(url) => <PluginView url={url()} api={api} screen={props.screen} class={styles.view} />}
      </Show>
    </section>
  )
}
