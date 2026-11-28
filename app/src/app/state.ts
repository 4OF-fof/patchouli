import { createSignal } from 'solid-js'
import type { Backend, LibraryState } from '../backend'
import type { Library } from '../model/library'
import type { SmartFolder } from '../model/smartFolder'
import type { ScreenInfo } from '../plugins/types'

export interface StateDeps {
  lib: Library
  screens?: ScreenInfo[]
  pinnedProjects?: string[]
  pinnedTags?: string[]
  smartFolders?: SmartFolder[]
  backend: Backend
  persist: (job: () => Promise<void>) => void
}

/** 開いているライブラリ、プラグインが足す画面、ピン留め、スマートフォルダ。 */
export function createLibraryState(d: StateDeps) {
  const { backend, persist } = d
  const [lib, setLib] = createSignal(d.lib)
  const [screens, setScreens] = createSignal(d.screens ?? [])

  const [pinnedProjects, setPinnedProjects] = createSignal(d.pinnedProjects ?? [])
  const [pinnedTags, setPinnedTags] = createSignal(d.pinnedTags ?? [])
  const [smartFolders, setSmartFolders] = createSignal(d.smartFolders ?? [])

  const state = (): LibraryState => ({
    pins: lib().pins,
    pinnedProjects: pinnedProjects(),
    pinnedTags: pinnedTags(),
    smartFolders: smartFolders(),
  })
  // 書いた値は次の更新まで読めないので、書き込みの順番が来てから読む
  const saveState = () => persist(() => backend.saveState(state()))
  return {
    lib,
    setLib,
    screens,
    setScreens,
    pinnedProjects,
    setPinnedProjects,
    pinnedTags,
    setPinnedTags,
    smartFolders,
    setSmartFolders,
    saveState,
  }
}
