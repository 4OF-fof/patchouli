/* プラグインの形。plugin.json と、Rust 側（src-tauri/core/src/plugin/）から届くもの。Rust 側と合わせる。 */

import type { Deps, Detail, Json, LinkApi, On, Permission, SettingValue, Targets, Type } from '../../plugins/sdk'
import type { Item } from '../model/library'
import type { IconRef, ToastLevel } from '@patchouli/ui'
import type { UiApi } from './ui'

export type {
  ItemCap,
  CommandDep,
  Deps,
  Manifest,
  On,
  Permission,
  PluginDep,
  Probe,
  SettingValue,
  Type,
} from '../../plugins/sdk'

/** サムネイルの表示方法。WASM の thumbnail が返す。 */
export type Fit = 'center' | 'top' | 'contain'

/** 本体がそのまま出す種類。WASM の thumbnail が返す。 */
export type Media = 'image' | 'video' | 'audio'

/** 受け持つ機能。 */
export type Part = 'thumbnail' | 'view' | 'hover' | 'details' | 'embed' | 'excerpt' | 'waveform' | 'archive'

export type By = 'wasm' | 'script'

/**
 * 右クリックメニューの項目を実行したあとの出し方。WIT の menu-output を画面に合わせたもの。
 * toast は短い知らせ、overlay は行の並び、screen は plugin.json の screens の画面をタブで開く。
 */
export type MenuOutput =
  | { toast: string; level?: ToastLevel }
  | { overlay: { title?: string; rows: Detail[] } }
  | { screen: { id: string; state?: Json } }

/** 受け持つもの。formats の Part に、右クリックメニューと link の WASM が受け持つものを足したもの。 */
export type CapPart = Part | 'menu' | 'link-thumbnail' | 'link-details' | 'link-excerpt' | 'inspect' | 'call' | 'job'

export interface Cap {
  part: CapPart
  by: By
}

export interface UiRef {
  plugin: string
  module: string
}

export interface FormatInfo {
  ext: string
  /** 受け持つプラグイン。本体が読む形式にはない。 */
  plugin?: string
  /** 受け持つプラグインの名前。形式の名前として出す。 */
  name: string
  thumbnail: boolean
  /** WASM の view が、詳細に出す画像を作る。 */
  decoded?: boolean
  /** 受け持つプラグインのスクリプト。mount・thumb・hover・embed を書き出していれば使う。 */
  module?: string
  /** スクリプトが thumb を書き出している。一覧のカードの画像をスクリプトが描く。 */
  scriptThumb?: boolean
  /** アーカイブとして中のファイルを一覧できる。 */
  archive?: boolean
  /** 本体が読むショートカット。URL ごとに受け持つものが描く。 */
  link?: boolean
  /** フォルダの種類のアイコン。スクリプトの kinds から読む。 */
  icon?: IconRef
  /** 拡張フォルダ（中を素材として扱うフォルダ）の種類。項目の形式ではなく、種類の表示名・アイコン・詳細表示に使う。 */
  assets?: boolean
}

/** URL のホスト名ごとに受け持つプラグイン。 */
export interface LinkInfo extends UiRef {
  host: string
}

/** スクリプトを持つプラグイン。画面・カード・/ メニューの項目は、スクリプトの書き出しから読む。 */
export interface ScriptInfo extends UiRef {
  name: string
  types: Type[]
  /** plugin.json の folder の handles（中に素材を置く拡張フォルダの種類）。 */
  folders?: string[]
  /** plugin.json の item の kinds（フォルダの素材として読む種類）。 */
  items?: string[]
  /** スクリプトを書き換えると変わる印。コア機能は空。 */
  stamp: string
}

/** コードブロックを描くもの。app は本体で、WASM もスクリプトもないコア機能だけが使う。 */
export type CodeBy = 'wasm' | 'script'

/** コードブロックの言語ごとに描くもの。module は、スクリプトが描くときの ES モジュール。 */
export interface CodeInfo {
  lang: string
  plugin: string
  by: CodeBy
  module?: string
}

/** ノートの / のメニューに足す項目。 */
export interface SlashInfo {
  plugin: string
  label: string
  icon: IconRef
  keys: string
  insert: string
}

/** ノートに足すもの。 */
export interface NotesInfo {
  code: CodeInfo[]
  slash: SlashInfo[]
}

/** プラグインが足す画面。 */
export interface ScreenInfo extends UiRef {
  id: string
  label: string
  icon: IconRef
  /** アプリとしてサイドバーの上段に出すか。 */
  app: boolean
  /** タブで開けるか。false ならアプリと同じく画面を 1 つだけ持つ。 */
  tab: boolean
  /** フォルダの右クリックメニューに出す項目名。 */
  folderMenu?: string
  /** 拡張フォルダの画面なら、その種類（<プラグイン ID>/<名前>）。 */
  folder?: string
}

export interface Problem {
  level: 'error' | 'warning'
  text: string
}

/** github はリポジトリ（owner/name）。入れるときは URL も渡せる。 */
export type PluginSource = { local: string } | { github: string }

export type Setting = {
  key: string
  label: string
  help?: string
  default: SettingValue
  value: SettingValue
} & (
  | { kind: 'toggle' }
  | { kind: 'number'; min?: number | null; max?: number | null; step?: number | null }
  /** multiline なら複数行の入力欄。 */
  | { kind: 'text'; multiline?: boolean }
  | { kind: 'choice'; choices: { value: string; label: string }[] }
  /** 端末ごとに OS の資格情報の保管庫に入れる文字列。画面では伏せて出す。 */
  | { kind: 'secret' }
  /** ライブラリのフォルダの ID。空文字列は none（省略時は「フォルダなし」）の選択肢。 */
  | { kind: 'folder'; none?: string | null; types?: (string | null)[] }
)

export type PluginState = 'active' | 'missing' | 'broken' | 'blocked' | 'disabled'

export interface PluginStatus {
  id: string
  name: string
  version?: string
  recorded?: string
  source?: PluginSource
  description: string
  /** プラグイン自体のアイコンの名前。 */
  icon?: string
  /** plugin.json の icons のうち使えるもの。名前 → data URL。 */
  icons?: Record<string, string>
  builtin: boolean
  dev: boolean
  enabled: boolean
  state: PluginState
  /** plugin.json に書いた type。 */
  types: Type[]
  /** plugin.json の dependencies。 */
  dependencies: Deps
  via: Via[]
  /** WASM が受け持つもの。 */
  caps: Cap[]
  formats: string[]
  /** 受け持つ URL のホスト名。 */
  links: string[]
  /** item の inspect の対象の拡張子。 */
  inspects: string[]
  /** 描くコードブロックの言語。 */
  code: string[]
  /** フォルダの素材として読む種類。 */
  kinds: string[]
  /** 中に素材を置く拡張フォルダの種類。 */
  folders: string[]
  /** 右クリックメニューの対象。 */
  menu?: Targets
  /** フックの対象。 */
  hook?: Targets
  /** フックが動くとき。 */
  on: On[]
  /** plugin.json の permissions。item・folder が前提とする権限も含む。 */
  permissions: Permission[]
  /** スクリプトを持つか。持つものは本体と同じ権限で動く。 */
  script: boolean
  /** plugin.json の fetch に書いたホスト名と、接続先にする設定（「設定：{ラベル}」）。 */
  fetch: string[]
  settings: Setting[]
  problems: Problem[]
  /** GitHub から入れたときの、リリースのタグ。 */
  tag?: string
  /** 調べて分かった、最新のリリースのタグ。 */
  latest?: string
  prerelease?: boolean
}

/** 素材を開けないときに、原因として出すプラグイン。 */
export type Blocker = Pick<PluginStatus, 'id' | 'name' | 'dev' | 'state'>

/** 一覧のカードとホバー表示で、素材を受け持つスクリプトとそれに渡す API。 */
export interface ItemUiHost {
  ui?: (item: Item, ui: UiRef) => { url: string; api: UiApi }
  /** ショートカットが指す URL の hover を受け持つ links のスクリプト。 */
  link?: (item: Item) => Promise<{ url: string; api: LinkApi } | undefined>
}

/** 入れる前に見せる、プラグインができること。 */
export interface Risk {
  /** 本体と同じ権限で動く。 */
  full: boolean
  permissions: Permission[]
  commands: string[]
  fetch: string[]
}

/** 取ってきて、入れるかを確かめてもらっているもの。 */
export interface Prepared {
  token: string
  plugin: PluginStatus
  /** 入っているものより増えたもの。初めて入れるときは全部。 */
  added: Risk
  first: boolean
  /** いま使っているものと競合する値。 */
  clashes: Clash[]
}

export interface PluginReport {
  plugins: PluginStatus[]
  commands?: CommandStatus[]
  conflicts?: Conflict[]
}

/** 競合を選べる欄。item の files・links と note の handles。 */
export type ConflictType = 'files' | 'links' | 'note'

/** 複数のプラグインが扱う handles の値。plugins はプラグインの id で、選んでいなければ先頭のもの（後から入れたもの）を使う。 */
export interface Conflict {
  type: ConflictType
  value: string
  plugins: string[]
  /** 使っているもの。 */
  chosen: string
  /** 利用者が選んだもの。 */
  picked: boolean
}

/** 入れようとしているものが、いま使っているもの（with）と競合する値。 */
export interface Clash {
  type: ConflictType
  value: string
  with: string
}

export interface CommandStatus {
  name: string
  path?: string
  version?: string
}

export interface Via {
  name: string
  plugin: string
  required: boolean
}

/** ファイルの詳細。rows はプラグインが足す行。 */
export interface ItemDetails {
  size: number
  rows: { label: string; value: string }[]
  /** 素材が指す URL。あれば、サイズの代わりに押して開ける URL の行を出す。 */
  url?: string
}

/** プラグインが右クリックメニューに足す項目。 */
export interface MenuEntry {
  id: string
  label: string
  /** plugin.json の icons の名前か、アプリ本体のアイコン名 */
  icon?: string
}

/** プラグイン 1 つが右クリックメニューに足す項目。 */
export interface MenuGroup {
  plugin: string
  items: MenuEntry[]
}

export type ItemView =
  | { kind: 'image'; url?: string }
  | { kind: 'video' }
  | { kind: 'audio' }
  /** fallback は、スクリプトの mount が false を返したときに出すもの。 */
  | { kind: 'ui'; plugin: string; url: string; fallback?: () => Promise<ItemView | null> }
  /** ファイルが指す URL。ui があれば links のプラグインが描き、なければページをそのまま出す。 */
  | { kind: 'link'; url: string; ui?: { plugin: string; url: string } }
  /** アーカイブの中のノート。読み取り専用で表示する。 */
  | { kind: 'note'; text: string }

export interface PluginActions {
  /** ZIP ファイルを選ぶ。選ばなかったときは undefined。 */
  pickZip?: () => Promise<string | undefined>
  /** 新しく入れるものを取ってくる。GitHub は最新のリリース。 */
  prepare?: (source: PluginSource) => Promise<Prepared>
  /** 記録したものを、記録した取得先から取ってくる。tag がなければ最新のリリース。 */
  prepareUpdate?: (id: string, tag?: string) => Promise<Prepared>
  commit?: (token: string) => Promise<void>
  cancel?: (token: string) => Promise<void>
  /** GitHub の最新のリリースのタグ。 */
  latest?: (id: string) => Promise<string>
  setPrerelease?: (id: string, prerelease: boolean) => Promise<void>
  remove?: (id: string) => Promise<void>
  setSetting?: (id: string, key: string, value: SettingValue) => Promise<void>
  setEnabled?: (id: string, dev: boolean, enabled: boolean) => Promise<void>
  /** 競合した値に使うものを選ぶ。plugin がなければ選んだものを外す。 */
  setChoice?: (type: ConflictType, value: string, plugin?: string) => Promise<void>
}
