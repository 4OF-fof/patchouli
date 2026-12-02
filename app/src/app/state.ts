import { type Accessor, createSignal } from 'solid-js'
import type { Backend, LibraryState } from '../backend'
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

/**
 * 画面が読むライブラリ・プラグインが足す画面・スマートフォルダ。書き換えは edits を通す。
 * lib はいつも同じオブジェクトを返し、項目とフォルダは変わっても同じオブジェクトのまま中身が変わる。あとで比べる値は写して持つ。
 */
export interface LibraryRead {
  lib: Accessor<Library>
  screens: Accessor<ScreenInfo[]>
  smartFolders: Accessor<SmartFolder[]>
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
  const read: LibraryRead = { lib: () => view, screens, smartFolders }

  const state = (): LibraryState => ({ pins: value().pins, smartFolders: smartFolders() })
  // 書いた値は次の更新まで読めないので、書き込みの順番が来てから読む
  const saveState = () => persist(() => backend.saveState(state()))
  return { read, value, setLib, setScreens, setSmartFolders, saveState }
}
