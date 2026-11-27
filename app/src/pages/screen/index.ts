import type { ScreenInfo } from '../../plugins/types'
import { type Page, definePage, str } from '../../shell/page'
import { ICON_NAMES, type IconName } from '../../ui/Icon/Icon'
import { PluginScreen } from './PluginScreen'

export interface ScreenView {
  s: 'screen'
  plugin: string
  id: string
  targets?: string[]
  /** プロジェクトの右クリックメニューから開いたときのプロジェクト名。 */
  project?: string
}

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
    return screens().some((s) => s.plugin === plugin && s.id === id && s.tab) && plugin && id
      ? { s: 'screen', plugin, id, ...(targets.length && { targets }), ...(project && { project }) }
      : undefined
  },
  component: PluginScreen,
})
