import type { Json } from '../../../plugins/sdk'
import type { ScreenInfo } from '../../plugins/types'
import { type Page, definePage, str } from '../../shell/page'
import { ICON_NAMES, type IconName } from '@patchouli/ui'
import { PluginScreen } from './PluginScreen'

export interface ScreenView {
  s: 'screen'
  plugin: string
  id: string
  targets?: string[]
  /** プロジェクトの右クリックメニューから開いたときのプロジェクト名。 */
  project?: string
  /** openScreen の state で渡された値。 */
  state?: Json
}

const isJson = (v: unknown): v is Json =>
  v === null ||
  typeof v === 'boolean' ||
  typeof v === 'number' ||
  typeof v === 'string' ||
  (Array.isArray(v) ? v.every(isJson) : typeof v === 'object' && Object.values(v).every(isJson))

export const screenIcon = (s: ScreenInfo): IconName => ICON_NAMES.find((n) => n === s.icon) ?? 'plugin'

export const screenOfView = (screens: ScreenInfo[], v: ScreenView) =>
  screens.find((s) => s.plugin === v.plugin && s.id === v.id)

export const screenPage: Page<ScreenView> = definePage({
  kind: 'screen',
  label: (v, { screens }) => screenOfView(screens(), v)?.label ?? '画面',
  icon: (v, { screens }) => {
    const s = screenOfView(screens(), v)
    return s ? screenIcon(s) : 'plugin'
  },
  restore: (x, { screens }) => {
    const [plugin, id] = [str(x.plugin), str(x.id)]
    const targets = Array.isArray(x.targets) ? x.targets.filter((t): t is string => typeof t === 'string') : []
    const project = str(x.project)
    const state = isJson(x.state) ? x.state : undefined
    return screens().some((s) => s.plugin === plugin && s.id === id && s.tab) && plugin && id
      ? {
          s: 'screen',
          plugin,
          id,
          ...(targets.length && { targets }),
          ...(project && { project }),
          ...(state !== undefined && { state }),
        }
      : undefined
  },
  component: PluginScreen,
})
