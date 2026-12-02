import { createSignal } from 'solid-js'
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
 * 開いているライブラリ、プラグインが足す画面、スマートフォルダ。
 * value は書き込みの元にする値で、setLib で作り直したものに置き換える。lib は画面が読む形で、いつも同じオブジェクトを返す。
 * lib の項目とフォルダは変わっても同じオブジェクトのまま中身が変わるので、あとで比べる値は value から取るか写して持つ。
 */
export function createLibraryState(d: StateDeps) {
  const { backend, persist } = d
  const [value, setLib] = createSignal(d.lib)
  const view = createLibraryView(value)
  const [screens, setScreens] = createSignal(d.screens ?? [])
  const [smartFolders, setSmartFolders] = createSignal(d.smartFolders ?? [])

  const state = (): LibraryState => ({ pins: value().pins, smartFolders: smartFolders() })
  // 書いた値は次の更新まで読めないので、書き込みの順番が来てから読む
  const saveState = () => persist(() => backend.saveState(state()))
  return { lib: () => view, value, setLib, screens, setScreens, smartFolders, setSmartFolders, saveState }
}
