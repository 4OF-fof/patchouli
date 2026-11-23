import { createContext, useContext } from 'solid-js'
import type { Backend } from '../backend'
import type { createBackground } from './background'
import type { createEdits } from './edits'
import type { createNavigation } from './navigation'
import type { createNotice } from './notice'
import type { createPlugins } from './plugins'
import type { createLibraryState } from './state'
import type { createViews } from './view'

export interface Services {
  backend: Backend
  library: ReturnType<typeof createLibraryState>
  views: ReturnType<typeof createViews>
  nav: ReturnType<typeof createNavigation>
  edits: ReturnType<typeof createEdits>
  notice: ReturnType<typeof createNotice>
  plugins: ReturnType<typeof createPlugins>
  background: ReturnType<typeof createBackground>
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
export const useLibrary = () => need('library')
export const useViews = () => need('views')
export const useNav = () => need('nav')
export const useEdits = () => need('edits')
export const useNotify = () => need('notice')
export const usePlugins = () => need('plugins')
export const useBackground = () => need('background')
