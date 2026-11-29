import type { Json } from '../../../plugins/sdk'
import type { ScreenInfo } from '../../plugins/types'

export interface ScreenView {
  s: 'screen'
  plugin: string
  id: string
  targets?: string[]
  /** プロジェクトの右クリックメニューから開いたときのプロジェクトの ID。 */
  project?: string
  /** openScreen の state で渡された値。 */
  state?: Json
}

export const screenOfView = (screens: ScreenInfo[], v: ScreenView) =>
  screens.find((s) => s.plugin === v.plugin && s.id === v.id)
