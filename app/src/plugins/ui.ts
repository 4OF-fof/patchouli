/*
 * 組み込み UI。プラグインの script.js の ES モジュールを、隔離せずに本体の画面で動かす。中身は default で書き出した PluginModule。
 * 本体の画面と同じ文書で動くので、SDK の Token に挙げた CSS 変数（@patchouli/ui と @patchouli/motion の tokens.css の「公開」の節）を使え、
 * 描く場所の中では、ボタンや入力欄などの素の要素に本体と同じ見た目が付き、select は本体の一覧で開く（PluginView）。
 */
import type { Api, Item, PluginModule } from '../../plugins/sdk'
import { shareModules } from './shared'

export type UiApi = Api
export type UiItem = Item
export type UiModule = PluginModule

const loaded = new Map<string, Promise<UiModule>>()

const MODULE_FNS = ['mount', 'hover', 'embed']
const LINK_FNS = ['mount', 'hover', 'embed']

const isFn = (v: unknown) => v === undefined || typeof v === 'function'
const isText = (v: unknown, k: string) => typeof Reflect.get(Object(v), k) === 'string'
const isLinks = (v: unknown) =>
  v === undefined || (typeof v === 'object' && v !== null && LINK_FNS.every((k) => isFn(Reflect.get(v, k))))
const isMounts = (v: unknown) =>
  v === undefined ||
  (typeof v === 'object' &&
    v !== null &&
    Object.values(v).every(
      (s: unknown) => typeof s === 'object' && s !== null && isText(s, 'label') && isFn(Reflect.get(s, 'mount')),
    ))
const isCode = (v: unknown) =>
  v === undefined ||
  (typeof v === 'object' &&
    v !== null &&
    Object.values(v).every(
      (c: unknown) =>
        typeof c === 'object' &&
        c !== null &&
        typeof Reflect.get(c, 'render') === 'function' &&
        isFn(Reflect.get(c, 'update')),
    ))
const isSlash = (v: unknown) =>
  v === undefined || (Array.isArray(v) && v.every((s: unknown) => isText(s, 'label') && isText(s, 'insert')))
const isInspect = (v: unknown) =>
  v === undefined ||
  (typeof v === 'object' &&
    v !== null &&
    typeof Reflect.get(v, 'mount') === 'function' &&
    (Reflect.get(v, 'label') === undefined || isText(v, 'label')))
const isModule = (m: unknown): m is UiModule =>
  typeof m === 'object' &&
  m !== null &&
  MODULE_FNS.every((k) => isFn(Reflect.get(m, k))) &&
  isLinks(Reflect.get(m, 'links')) &&
  isMounts(Reflect.get(m, 'screens')) &&
  isCode(Reflect.get(m, 'code')) &&
  isMounts(Reflect.get(m, 'covers')) &&
  isSlash(Reflect.get(m, 'slash')) &&
  isInspect(Reflect.get(m, 'inspect'))

export const loadUi = (url: string): Promise<UiModule> => {
  let m = loaded.get(url)
  if (!m) {
    shareModules()
    m = import(/* @vite-ignore */ url).then((ns: unknown) => {
      const mod: unknown = typeof ns === 'object' && ns !== null ? Reflect.get(ns, 'default') : undefined
      if (!isModule(mod))
        throw new Error(
          `default エクスポートの ${MODULE_FNS.join('・')}、links の ${LINK_FNS.join('・')}、screens と covers の label・mount、code の render・update、slash の label・insert、inspect の label・mount のいずれかの形が正しくありません`,
        )
      return mod
    })
    loaded.set(url, m)
    m.catch(() => loaded.delete(url))
  }
  return m
}
