import { createContext, useContext } from 'solid-js'
import type { Backend } from '../backend'
import type { createBackground } from './background'
import type { createEdits } from './edits'
import type { createNavigation } from './navigation'
import type { createNotice } from './notice'
import type { createPlugins } from './plugins'
import type { createLibraryState } from './state'
import type { View, createViews } from './view'

/** 骨組みが受け持つもののうち、page から使うもの */
export interface Shell {
  /** 開いているライブラリの場所 */
  location?: string
  /** 開いているライブラリの名前 */
  libraryName?: () => string
  /** 開いているライブラリの名前を変える。変えられない環境では undefined */
  renameLibrary?: (name: string) => Promise<void>
  /** ライブラリを切り替える。切り替えられない環境では undefined */
  switchLibrary?: () => void
}

/** サイドバーのピンのうち、page から使うもの */
export interface Pins {
  /** 並べた順のピン。key は起動時に開くものに使う名前、views はペインごとの画面、label は出す名前 */
  list: () => { id: string; key: string; label: string; views: View[] }[]
  /** v の画面のピンを末尾に足す */
  add: (v: View) => void
}

export interface Services {
  backend: Backend
  shell: Shell
  library: ReturnType<typeof createLibraryState>
  views: ReturnType<typeof createViews>
  nav: ReturnType<typeof createNavigation>
  edits: ReturnType<typeof createEdits>
  notice: ReturnType<typeof createNotice>
  plugins: ReturnType<typeof createPlugins>
  background: ReturnType<typeof createBackground>
  pins: Pins
}

const Context = createContext<Partial<Services>>({})

/** page が使うサービス。見本では使うものだけを渡せばよい。 */
export const ServicesProvider = Context

const need = <K extends keyof Services>(key: K): Services[K] => {
  const s = useContext(Context)[key]
  if (!s) throw new Error(`サービス「${key}」が渡されていません`)
  return s
}

export const useBackend = () => need('backend')
export const useShell = () => need('shell')
export const useLibrary = () => need('library')
export const useViews = () => need('views')
export const useNav = () => need('nav')
export const useEdits = () => need('edits')
export const useNotify = () => need('notice')
export const usePlugins = () => need('plugins')
export const useBackground = () => need('background')
export const usePins = () => need('pins')
