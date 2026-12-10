/*
 * 組み込み UI。プラグインの script.js の ES モジュールを、隔離せずに本体の画面で動かす。中身は default で書き出した PluginModule。
 * 本体の画面と同じ文書で動くので、SDK の Token に挙げた CSS 変数（@patchouli/ui と @patchouli/motion の tokens.css の「公開」の節）を使え、
 * 描く場所の中では、ボタンや入力欄などの素の要素に本体と同じ見た目が付き、select は本体の一覧で開く（PluginView）。
 */
import { createSignal } from 'solid-js'
import type { Api, Item, PluginModule } from '../../plugins/sdk'
import wit from '../../plugins/sdk/wit/plugin.wit?raw'
import type { Item as LibItem } from '../model/library'
import { onFailureElsewhere, shareModules } from './shared'

export type UiApi = Api
export type UiItem = Item
export type UiModule = PluginModule

/** スクリプトに渡す素材情報。 */
export const uiItemOf = (it: LibItem): UiItem => ({
  id: it.id,
  name: it.name,
  ext: it.ext,
  url: it.src,
  thumb: it.thumb,
})

const loaded = new Map<string, Promise<UiModule>>()

/** 本体の SDK バージョン。WIT のパッケージのバージョンと同じ。 */
const SDK_VERSION = /^package patchouli:plugin@(\S+);/m.exec(wit)?.[1] ?? ''

const versionOf = (v: string) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined
}

/** WASM と同じく、同じマイナーバージョン（1.0 以降は同じメジャーバージョン）で本体以下のものを読み込む。 */
const checkSdk = (v: unknown) => {
  if (typeof v !== 'string') throw new Error('スクリプトに SDK バージョンが記載されていないため、読み込めません')
  const s = versionOf(v)
  const h = versionOf(SDK_VERSION)
  if (!s || !h) throw new Error(`スクリプトの SDK バージョン（${v}）の形式が正しくありません`)
  const at = s.findIndex((n, i) => n !== h[i])
  if (at >= 0 && s[at] > h[at])
    throw new Error(`スクリプトの SDK バージョン（${v}）がアプリ（${SDK_VERSION}）より新しいため、読み込めません`)
  if (s[0] !== h[0] || (s[0] === 0 && s[1] !== h[1]))
    throw new Error(`スクリプトの SDK バージョン（${v}）に互換性がないため、読み込めません`)
}

const MODULE_FNS = ['mount', 'thumb', 'hover', 'embed']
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
  isSlash(Reflect.get(m, 'slash')) &&
  isInspect(Reflect.get(m, 'inspect'))

/** スクリプトの URL ごとの印。書き換えたスクリプトだけ印が変わる。読み込みと CSS は、印を付けた URL ごとに持つ */
let stamps: ReadonlyMap<string, string> = new Map()
const [stamped, setStamped] = createSignal(0)

const keyOf = (url: string) => {
  const s = stamps.get(url)
  return s ? `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(s)}` : url
}

/** url のスクリプトのいまの版。描いているスクリプトは、これが変わったら読み直す。 */
export const scriptVersion = (url: string) => {
  stamped()
  return keyOf(url)
}

/**
 * スクリプトの CSS（build が .module.css をまとめ、名前付きの export の css に入れたもの）。
 * 本体の窓の head に置き、別のウィンドウには frame の mirror が写す。
 * スクリプトを書き換えると古くなり、描いている画面がなくなったものから外す。
 */
interface Sheet {
  url: string
  css: string
  el?: HTMLStyleElement
  users: number
  stale: boolean
}

const sheets = new Map<string, Sheet>()

const putSheet = (s: Sheet) => {
  if (s.el) return
  s.el = document.createElement('style')
  s.el.textContent = s.css
  document.head.append(s.el)
}

const dropSheet = (s: Sheet) => {
  s.el?.remove()
  s.el = undefined
}

/** url のいまの版のスクリプトで描いているあいだ、その CSS を外さない。戻り値の関数で放す。 */
export const holdStyle = (url: string) => {
  const s = sheets.get(keyOf(url))
  if (!s) return () => {}
  s.users++
  putSheet(s)
  return () => {
    s.users--
    if (s.stale && !s.users) dropSheet(s)
  }
}

/**
 * プラグインを読み込んだときに、スクリプトの URL ごとの印を渡す。
 * 印が変わったスクリプトの CSS は描いている画面がないものから外し、描いているスクリプトには読み直させる。
 */
export const setScriptStamps = (next: ReadonlyMap<string, string>) => {
  stamps = next
  for (const [key, s] of sheets) {
    if (keyOf(s.url) === key) continue
    s.stale = true
    if (!s.users) dropSheet(s)
  }
  setStamped((n) => n + 1)
}

let report: (url: string, e: unknown) => void = () => {}

/** スクリプトの読み込みと描画の失敗を知らせる先を決める。 */
export const onScriptError = (fn: (url: string, e: unknown) => void) => {
  report = fn
}

export const scriptFailed = (url: string, e: unknown) => report(url, e)

onFailureElsewhere((stack, e) => {
  const url = [...loaded.keys()].find((u) => stack.includes(u))
  if (url) report(url, e)
  else console.error('プラグインの描画に失敗した', e)
})

/** url のスクリプトのいまの版を読み込む。 */
export const loadUi = (url: string): Promise<UiModule> => {
  const key = keyOf(url)
  let m = loaded.get(key)
  if (!m) {
    shareModules()
    m = import(/* @vite-ignore */ key).then((ns: unknown) => {
      checkSdk(Reflect.get(Object(ns), 'sdk'))
      const mod: unknown = typeof ns === 'object' && ns !== null ? Reflect.get(ns, 'default') : undefined
      if (!isModule(mod))
        throw new Error(
          `default エクスポートの ${MODULE_FNS.join('・')}、links の ${LINK_FNS.join('・')}、screens の label・mount、code の render・update、slash の label・insert、inspect の label・mount のいずれかの形が正しくありません`,
        )
      const css: unknown = Reflect.get(Object(ns), 'css')
      if (typeof css === 'string' && css && !sheets.has(key)) {
        // 読み込んでいるあいだに書き換わったものは、古いものとして扱う
        const s = { url, css, users: 0, stale: keyOf(url) !== key }
        sheets.set(key, s)
        if (!s.stale) putSheet(s)
      }
      return mod
    })
    loaded.set(key, m)
    m.catch((e: unknown) => {
      loaded.delete(key)
      report(key, e)
    })
  }
  return m
}
