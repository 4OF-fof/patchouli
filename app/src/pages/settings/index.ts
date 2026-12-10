import { type Page, definePage } from '../../shell/page'
import { SettingsPage } from './SettingsPage'

export interface SettingsView {
  s: 'settings'
}

export const settingsPage: Page<SettingsView> = definePage({
  kind: 'settings',
  label: () => '設定',
  icon: () => 'settings',
  restore: () => ({ s: 'settings' }),
  component: SettingsPage,
})
