import { createSignal } from 'solid-js'
import type { Backend, LibraryState } from '../backend'
import type { Folder } from '../model/folder'
import type { Library } from '../model/library'
import type { SmartFolder } from '../model/smartFolder'
import type { ScreenInfo } from '../plugins/types'

export interface StateDeps {
  lib: Library
  screens?: ScreenInfo[]
  folders?: Folder[]
  smartFolders?: SmartFolder[]
  backend: Backend
  persist: (job: () => Promise<void>) => void
}

/** 開いているライブラリ、プラグインが足す画面、スマートフォルダ。 */
export function createLibraryState(d: StateDeps) {
  const { backend, persist } = d
  const [lib, setLib] = createSignal(d.lib)
  const [screens, setScreens] = createSignal(d.screens ?? [])
  const [folders, setFolders] = createSignal(d.folders ?? [])
  const [smartFolders, setSmartFolders] = createSignal(d.smartFolders ?? [])

  const state = (): LibraryState => ({ pins: lib().pins, smartFolders: smartFolders() })
  // 書いた値は次の更新まで読めないので、書き込みの順番が来てから読む
  const saveState = () => persist(() => backend.saveState(state()))
  return { lib, setLib, screens, setScreens, folders, setFolders, smartFolders, setSmartFolders, saveState }
}
