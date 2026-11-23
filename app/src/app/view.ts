import type { Accessor } from 'solid-js'
import type { IconName } from '../ui/Icon/Icon'
import type { ScreenStart } from '../model/prefs'
import { PAGES, type View, pageOf } from '../pages'
import type { PageEnv } from '../shell/page'

export type { View } from '../pages'

export type Place = 'home' | 'all' | 'tags' | 'projects' | 'tidy' | ScreenStart

/** プラグインが足す画面。 */
export interface ScreenPlace {
  place: ScreenStart
  label: string
  icon: IconName
}

export type BarState = 'closed' | 'search' | 'command' | 'prompt' | 'help' | 'plugins' | 'libraries' | 'settings'

export interface BarRequest {
  state: BarState
  plugin?: { id: string; dev: boolean }
}

export interface Tab {
  id: number
  stack: Accessor<View[]>
  setStack: (s: View[]) => void
  /** 戻って外れた段。近いものから並べる。 */
  ahead: Accessor<View[]>
  back: () => void
  forward: () => void
  /** 裏に開いたタブの、開いたもとのタブ。 */
  from?: Tab
}

export const recordOf = (x: unknown): Record<string, unknown> =>
  typeof x === 'object' && x !== null ? Object.fromEntries(Object.entries(x)) : {}

/** タブの 1 段を書き出せる形にする。 */
export const savedView = (v: View) => pageOf(v).save(v)

/** 画面ごとの名前・アイコンと、保存したタブの読み込み。中身は登録した page が持つ。 */
export function createViews(env: PageEnv) {
  const labelOf = (v: View) => pageOf(v).label(v, env)
  const iconOf = (v: View) => pageOf(v).icon(v, env)
  /** 保存したタブの 1 段を読む。from は、そのタブで 1 つ前の段。 */
  const viewOf = (saved: unknown, from?: View): View | undefined => {
    const x = recordOf(saved)
    return Object.values(PAGES)
      .find((p) => p.kind === x.s)
      ?.restore(x, { ...env, from })
  }
  return { labelOf, iconOf, viewOf }
}
