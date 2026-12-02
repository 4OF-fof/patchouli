import { type Accessor, type Component, type Signal, createContext, createSignal, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'
import type { Tab } from '../app/view'
import type { Library } from '../model/library'
import type { SmartFolder } from '../model/smartFolder'
import type { View } from '../pages'
import type { ScreenInfo } from '../plugins/types'
import type { OpenIn } from './tabs/newTab'
import type { IconRef } from '@patchouli/ui'

export interface PageEnv {
  lib: Accessor<Library>
  screens: Accessor<ScreenInfo[]>
  smartFolders: Accessor<SmartFolder[]>
  /** URL を受け持つプラグインの ID。 */
  linkPlugin: (url: string) => string | undefined
}

export interface PageDef<V extends { s: string }> {
  kind: V['s']
  /** タブとパンくずに出す名前 */
  label: (v: V, env: PageEnv) => string
  icon: (v: V, env: PageEnv) => IconRef
  /** タブを書き出す形。省くとそのまま書き出す */
  save?: (v: V) => unknown
  /** 書き出した形から戻す。戻せないときは undefined。from はそのタブで 1 つ前の段 */
  restore: (saved: Record<string, unknown>, env: PageEnv & { from?: View }) => V | undefined
  /**
   * ライブラリやプラグインが変わったあとも開けるか。開けなければ undefined、中身を合わせるなら直した View を返し、変わらなければ v をそのまま返す。
   * タブ・Peek・ピンから開けなくなった画面を外すのに使う。省くといつも開ける
   */
  keep?: (v: V, env: PageEnv) => V | undefined
  component: Component<{ view: V }>
}

/** 種類を問わずに扱えるようにした定義。V は View の共用体を作るためだけに持つ。 */
export interface Page<V> {
  kind: string
  label: (v: { s: string }, env: PageEnv) => string
  icon: (v: { s: string }, env: PageEnv) => IconRef
  save: (v: { s: string }) => unknown
  restore: (saved: Record<string, unknown>, env: PageEnv & { from?: View }) => V | undefined
  keep: (v: { s: string }, env: PageEnv) => V | undefined
  render: (v: { s: string }) => JSX.Element
}

/**
 * V は受け取る変数の型注釈から決める（`const p: Page<XView> = definePage({...})`）。
 * View の共用体はこの返り値から作るので、型注釈がないと定義の中で View を使ったところが循環する。
 */
export function definePage<V extends { s: string }>(d: PageDef<NoInfer<V>>): Page<V> {
  const own = (v: { s: string }): v is V => v.s === d.kind
  const C = d.component
  return {
    kind: d.kind,
    label: (v, env) => (own(v) ? d.label(v, env) : ''),
    icon: (v, env) => (own(v) ? d.icon(v, env) : 'file'),
    save: (v) => (own(v) && d.save ? d.save(v) : v),
    restore: d.restore,
    keep: (v, env) => (!own(v) ? undefined : d.keep ? d.keep(v, env) : v),
    render: (v) => (own(v) ? <C view={v} /> : undefined),
  }
}

export const str = (x: unknown) => (typeof x === 'string' ? x : undefined)

export interface PageContext {
  /** 重ねて表示（Peek）では undefined */
  tab: Tab | undefined
  view: Accessor<View>
  /** いま操作しているタブか */
  active: Accessor<boolean>
  open: (v: View, o?: OpenIn) => void
  back: () => void
}

const Context = createContext<PageContext | undefined>(undefined)

export const PageProvider = Context

/** 1 つのタブの page に渡すもの。 */
export function usePage() {
  const p = useContext(Context)
  if (!p) throw new Error('PageProvider が置かれていません')
  return p
}

/**
 * View ごとに持つ UI の状態（開いているタブ・検索語・動いた位置など）を作る。View に書くと画面が作り直されるので、View を鍵に別に持つ。
 * モジュールの直下で作り、画面では View を渡して同じシグナルを受け取る。画面の外（タブの名前など）からも引ける
 */
export function viewState<V extends object, T>(init: (v: V) => Exclude<T, Function>): (v: V) => Signal<T> {
  const kept = new WeakMap<V, Signal<T>>()
  return (v) => {
    let s = kept.get(v)
    if (!s) kept.set(v, (s = createSignal<T>(init(v))))
    return s
  }
}
