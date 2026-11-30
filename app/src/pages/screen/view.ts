import type { Json } from '../../../plugins/sdk'
import type { ScreenInfo } from '../../plugins/types'

export interface ScreenView {
  s: 'screen'
  plugin: string
  id: string
  /** 開いた経路。省くと app（サイドバー・コマンド・起動時）。拡張フォルダから開いたものは folder のページが描く。 */
  from?: 'menu' | 'screen'
  /** 右クリックメニューで選んでいた項目か、openScreen の items で渡された項目の ID。 */
  items?: string[]
  /** プロジェクトの右クリックメニューから開いたときのプロジェクトの ID。 */
  project?: string
  /** openScreen の state で渡された値。 */
  state?: Json
}

export const screenOfView = (screens: ScreenInfo[], v: ScreenView) =>
  screens.find((s) => s.plugin === v.plugin && s.id === v.id)
