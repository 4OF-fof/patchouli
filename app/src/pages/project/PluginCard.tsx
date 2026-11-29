import { Show, createEffect, createMemo } from 'solid-js'
import type { CoverApi, Json } from '../../../plugins/sdk'
import { useLibrary } from '../../app/services'
import { PluginView } from '../../media/PluginView/PluginView'
import type { Item, Library, PluginCard as Part } from '../../model/library'
import type { CardHost, CoverInfo } from '../../plugins/types'
import { libraryItemOf, projectRef } from '../../plugins/libraryItem'
import styles from './Cover.module.css'

export interface PluginCardProps {
  lib: Library
  host: CardHost
  info: CoverInfo
  part: { id: string } & Part
  /** プロジェクトの ID */
  project: string
  items: Item[]
  editing: boolean
  onValue: (value?: Json) => void
}

const same = (a?: Json, b?: Json) => JSON.stringify(a) === JSON.stringify(b)

/** プラグインが描く概要のカードの中身。 */
export function PluginCard(props: PluginCardProps) {
  const pins = createMemo(() => new Set(props.lib.pins))
  const items = createMemo(() => props.items.map((it) => libraryItemOf(it, props.lib, pins())))
  const changeSubs = new Set<() => void>()
  const editSubs = new Set<(editing: boolean) => void>()
  let value = props.part.value
  createEffect(
    items,
    () => {
      for (const fn of changeSubs) fn()
    },
    { defer: true },
  )
  // 自分で残した値が戻ってきたときは知らせない
  createEffect(
    () => props.part.value,
    (v) => {
      if (same(v, value)) return
      value = v
      for (const fn of changeSubs) fn()
    },
    { defer: true },
  )
  createEffect(
    () => props.editing,
    (e) => {
      for (const fn of editSubs) fn(e)
    },
    { defer: true },
  )
  const { folders } = useLibrary()
  const foldersSubs = new Set<() => void>()
  createEffect(
    () => folders(),
    () => {
      for (const fn of foldersSubs) fn()
    },
    { defer: true },
  )
  const own = props.host.own(props.part.plugin)
  const api: CoverApi = {
    ...own,
    ...props.host.page(props.part.plugin),
    get project() {
      return projectRef(props.lib, props.project) ?? { id: props.project, name: '' }
    },
    id: props.part.id,
    get value() {
      return value === undefined ? undefined : structuredClone(value)
    },
    setValue: (v) => {
      const next = v === undefined ? undefined : structuredClone(v)
      if (same(next, value)) return
      value = next
      props.onValue(next)
    },
    get editing() {
      return props.editing
    },
    onEditing: (fn) => {
      editSubs.add(fn)
      return () => editSubs.delete(fn)
    },
    projectItems: () => items(),
    onChange: (fn) => {
      changeSubs.add(fn)
      return () => changeSubs.delete(fn)
    },
    onFoldersChange: (fn) => {
      foldersSubs.add(fn)
      return () => foldersSubs.delete(fn)
    },
    open: (id, opts) => {
      if (!props.lib.byId.has(id)) throw new Error(`項目「${id}」が見つかりません`)
      props.host.open(id, opts)
    },
    openTag: (tag, opts) => props.host.openTag(tag, opts),
  }
  return (
    // プラグインを読み直してスクリプトが変わったら、描き直す
    <Show
      when={props.host.url(props.info)}
      keyed
      fallback={<span class={styles.none}>この環境ではカードを表示できません</span>}
    >
      {(url) => <PluginView url={url} api={api} cover={props.info.card} />}
    </Show>
  )
}
