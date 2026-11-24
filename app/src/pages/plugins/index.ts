import { type Page, definePage, str } from '../../shell/page'
import { PluginPage, ToolPage } from './PluginPage'
import { PluginsPage } from './PluginsPage'

export interface PluginsView {
  s: 'plugins'
}

export interface PluginView {
  s: 'plugin'
  id: string
  dev: boolean
  /** 開いたときの名前。帯とパンくずに出す */
  name: string
}

export interface ToolView {
  s: 'tool'
  name: string
}

export const pluginsPage: Page<PluginsView> = definePage({
  kind: 'plugins',
  label: () => 'プラグイン',
  icon: () => 'plugin',
  restore: () => ({ s: 'plugins' }),
  component: PluginsPage,
})

export const pluginPage: Page<PluginView> = definePage({
  kind: 'plugin',
  label: (v) => v.name,
  icon: () => 'plugin',
  restore: (x) => {
    const id = str(x.id)
    return id ? { s: 'plugin', id, dev: x.dev === true, name: str(x.name) ?? id } : undefined
  },
  component: PluginPage,
})

export const toolPage: Page<ToolView> = definePage({
  kind: 'tool',
  label: (v) => v.name,
  icon: () => 'plugin',
  restore: (x) => {
    const name = str(x.name)
    return name ? { s: 'tool', name } : undefined
  },
  component: ToolPage,
})
