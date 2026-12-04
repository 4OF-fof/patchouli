import type { Accessor } from 'solid-js'
import type { IconRef } from '@patchouli/ui'
import type { ScreenStart } from '../model/prefs'
import { PAGES, type View, pageOf } from '../pages'
import type { PageEnv } from '../shell/page'

export type { View } from '../pages'

/** プラグインが足す画面。 */
export interface AppScreen {
  key: ScreenStart
  label: string
  icon: IconRef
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
  /** サイドバーの行き先から開いたタブの、その行き先の名前。そのタブから開いたタブも引き継ぐ。 */
  origin?: string
  /** 中で音が鳴っているか。 */
  playing: Accessor<boolean>
  /** 中で音を出すもの（source）が、鳴っているかを知らせる。どれか 1 つでも鳴っていれば playing にする */
  sound: (source: object, on: boolean) => void
}

export const sameView = (a: View | undefined, b: View) => JSON.stringify(a) === JSON.stringify(b)

const FAMILY: Record<View['s'], string> = {
  all: 'list',
  clist: 'list',
  folder: 'list',
  archive: 'list',
  smart: 'list',
  tlist: 'list',
  tag: 'list',
  asset: 'asset',
  entry: 'asset',
  note: 'note',
  web: 'web',
  screen: 'screen',
  tidy: 'tidy',
  trash: 'trash',
  settings: 'manage',
  plugins: 'manage',
  plugin: 'manage',
  tool: 'manage',
  blank: 'blank',
}

/** 画面の系統。プラグインの画面は、プラグインごとに分ける */
const familyOf = (v: View) => (v.s === 'screen' ? `screen:${v.plugin}` : FAMILY[v.s])

/** from の画面の中で to を開いたとき、その場で進むか。違う系統なら重ねて表示（Peek）で開く。空のタブからはいつも進む */
export const sameFamily = (from: View | undefined, to: View) =>
  !from || from.s === 'blank' || familyOf(from) === familyOf(to)

export const recordOf = (x: unknown): Record<string, unknown> =>
  typeof x === 'object' && x !== null ? Object.fromEntries(Object.entries(x)) : {}

/** タブの 1 段を書き出せる形にする。 */
export const savedView = (v: View) => pageOf(v).save(v)

/** 画面ごとの名前・アイコンと、保存したタブの読み込み。中身は登録した page が持つ。 */
export function createViews(env: PageEnv) {
  const labelOf = (v: View) => pageOf(v).label(v, env)
  const iconOf = (v: View) => pageOf(v).icon(v, env)
  const keepOf = (v: View): View | undefined => pageOf(v).keep(v, env)
  /** 保存したタブの 1 段を読む。from は、そのタブで 1 つ前の段。 */
  const viewOf = (saved: unknown, from?: View): View | undefined => {
    const x = recordOf(saved)
    return Object.values(PAGES)
      .find((p) => p.kind === x.s)
      ?.restore(x, { ...env, from })
  }
  return { labelOf, iconOf, keepOf, viewOf, saveOf: savedView }
}
