import { isJson } from '../../plugins/json'
import { type Page, definePage, str } from '../../shell/page'
import { PluginScreen } from './PluginScreen'
import { type ScreenView, screenOfView } from './view'

export { type ScreenView, screenOfView }

export const screenPage: Page<ScreenView> = definePage({
  kind: 'screen',
  label: (v, { screens }) => screenOfView(screens(), v)?.label ?? '画面',
  icon: (v, { screens }) => screenOfView(screens(), v)?.icon ?? 'plugin',
  restore: (x, { screens }) => {
    const [plugin, id] = [str(x.plugin), str(x.id)]
    const from = x.from === 'menu' || x.from === 'screen' ? x.from : undefined
    const items = Array.isArray(x.items) ? x.items.filter((t): t is string => typeof t === 'string') : []
    const folder = str(x.folder)
    const state = isJson(x.state) ? x.state : undefined
    return screens().some((s) => s.plugin === plugin && s.id === id && s.tab) && plugin && id
      ? {
          s: 'screen',
          plugin,
          id,
          ...(from && { from }),
          ...(items.length && { items }),
          ...(folder && { folder }),
          ...(state !== undefined && { state }),
        }
      : undefined
  },
  keep: (v, { screens }) => (screenOfView(screens(), v) ? v : undefined),
  component: PluginScreen,
})
