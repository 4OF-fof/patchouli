import { type Accessor, createMemo, createSignal, onCleanup } from 'solid-js'
import type { Backend, ItemFilters, LibraryState, Trashed } from '../backend'
import { type PluginField, pluginField } from '../model/condition'
import type { Library } from '../model/library'
import { createLibraryView } from '../model/libraryView'
import type { SmartFolder } from '../model/smartFolder'
import type { ScreenInfo } from '../plugins/types'

export interface StateDeps {
  lib: Library
  screens?: ScreenInfo[]
  smartFolders?: SmartFolder[]
  backend: Backend
  persist: (job: () => Promise<void>) => void
}

/** 素材の ID ごとの、プラグインの段の値 */
export type PluginValues = ReadonlyMap<string, ReadonlyMap<PluginField, readonly string[]>>

/**
 * 画面が読むライブラリ・プラグインが足す画面・スマートフォルダ・削除済み。書き換えは edits を通す。
 * lib はいつも同じオブジェクトを返し、項目とフォルダは変わっても同じオブジェクトのまま中身が変わる。あとで比べる値は写して持つ。
 */
export interface LibraryRead {
  lib: Accessor<Library>
  screens: Accessor<ScreenInfo[]>
  smartFolders: Accessor<SmartFolder[]>
  /** 削除済み。削除した日時の新しい順 */
  trashed: Accessor<Trashed[]>
  /** プラグインが詳細欄の行に付けた絞り込みの値 */
  filters: Accessor<PluginValues>
  /** ライブラリのいずれかの素材が値を持つプラグインの段 */
  filterFields: Accessor<PluginField[]>
}

/** 届いた値を values に入れる。full なら入れ替える */
function putFilters(values: Map<string, ReadonlyMap<PluginField, string[]>>, got: ItemFilters, full: boolean) {
  if (full) values.clear()
  for (const [id, list] of Object.entries(got)) {
    if (!list.length) {
      values.delete(id)
      continue
    }
    const m = new Map<PluginField, string[]>()
    for (const x of list) {
      const f = pluginField(x.plugin, x.label)
      m.set(f, [...(m.get(f) ?? []), x.value])
    }
    values.set(id, m)
  }
}

/**
 * 開いているライブラリ、プラグインが足す画面、スマートフォルダ。read は画面に渡す読み取りの口。
 * value は書き込みの元にする値で、setLib で作り直したものに置き換える。どちらも書き込む所（edits・background・plugins）にだけ渡す。
 */
export function createLibraryState(d: StateDeps) {
  const { backend, persist } = d
  const [value, setLib] = createSignal(d.lib)
  const view = createLibraryView(value)
  const [screens, setScreens] = createSignal(d.screens ?? [])
  const [smartFolders, setSmartFolders] = createSignal(d.smartFolders ?? [])
  const [trashed, setTrashed] = createSignal<Trashed[]>([])
  const unwatch = backend.trash?.watch(setTrashed)
  if (unwatch) onCleanup(unwatch)
  // 素材が多いと値の知らせが続けて届くため、Map を作り直さずに中身を変えて知らせる
  const values = new Map<string, ReadonlyMap<PluginField, string[]>>()
  const [filters, setFilters] = createSignal<PluginValues>(values, { equals: false })
  const unwatchFilters = backend.watchFilters?.((got, full) => {
    putFilters(values, got, full)
    setFilters(values)
  })
  if (unwatchFilters) onCleanup(unwatchFilters)
  const filterFields = createMemo(() => {
    const out = new Set<PluginField>()
    for (const m of filters().values()) for (const f of m.keys()) out.add(f)
    return [...out]
  })
  const read: LibraryRead = { lib: () => view, screens, smartFolders, trashed, filters, filterFields }

  const state = (): LibraryState => ({ pins: value().pins, smartFolders: smartFolders() })
  // 書いた値は次の更新まで読めないので、書き込みの順番が来てから読む
  const saveState = () => persist(() => backend.saveState(state()))
  return { read, value, setLib, setScreens, setSmartFolders, saveState }
}
