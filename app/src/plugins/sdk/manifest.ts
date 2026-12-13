/* 旧画面が使う plugin.json の型。SDK から外したスクリプトの仕組みの型で、旧画面と一緒に消す。 */

/**
 * プラグインが持つ機能の種類。plugin.json の types のキー。
 * - item: 項目の表示と情報。ファイルの形式（files）・URL のホスト名（links）・フォルダの素材の種類（kinds）を受け持ち、素材の詳細欄に節（inspect）を足す
 * - note: ノートのコードブロック（言語名）。WASM の code の render かスクリプトが描画する
 * - menu: 右クリックメニュー。WASM の menu・run-menu が処理する
 * - hook: 取り込みや変更のときに呼ぶフック。WASM の hook が処理する
 */
export type Type = 'item' | 'note' | 'menu' | 'hook'

/**
 * フックが動くとき。
 * - added: 取り込み時（右クリックメニューで作成したノートや追加した素材を含む）
 * - changed: 内容変更時（ノートは編集後に画面を離れたとき、ファイルは外部での変更を検出したとき）
 * - edited: 名前・タグ・フォルダの変更時
 *
 * フック内で行われた変更に対してはフックは再実行されない。
 */
export type On = 'added' | 'changed' | 'edited'

/**
 * プラグインに許可するコアの操作の権限。指定していない権限の操作は使用できず、その操作の WIT の interface を import する WASM は読み込まれない。
 * item・folder は read.asset を指定しなくても使用できる。使える場面は決まっている。
 * 表示の処理（サムネイル・詳細・inspect など）は読み取り（read.*・search.similar）だけ、call・job は作る（create.*）まで、右クリックメニューとフックはすべて。
 */
export type Permission =
  | 'read.metadata'
  | 'read.note'
  | 'read.asset'
  | 'search.similar'
  | 'create.note'
  | 'write.note'
  | 'write.metadata'
  | 'create.asset'
  | 'write.asset'
  | 'export.clipboard'
  | 'export.file'

/** 外部コマンドのバージョン取得方法。args で実行し、出力から正規表現 pattern でバージョン文字列を抽出する（キャプチャグループがあれば第 1 グループ）。 */
export interface Probe {
  args?: string[]
  pattern: string
}

/** 依存する外部コマンド 1 件の設定。min を指定する場合は version も必須。 */
export interface CommandDep {
  min?: string
  version?: Probe
  /** 用途の説明。プラグイン一覧に表示される。 */
  description?: string
  /** true なら、見つからなくても機能を止めない。 */
  optional?: boolean
}

/** 依存する他プラグイン 1 件の設定。 */
export interface PluginDep {
  min?: string
  /** true なら、有効でなくても機能を止めない。 */
  optional?: boolean
}

/** 依存関係の設定。optional でない依存を満たさないプラグインは使用されない。 */
export interface Deps {
  /**
   * 外部コマンド（コマンド名 → 最小バージョンなど）。PATH または設定で指定された場所から検索する。
   * 外部コマンドは WASM サンドボックスの外で、アプリ本体と同じ権限で実行される。
   */
  commands?: Record<string, CommandDep>
  /** 依存プラグイン（プラグイン ID → 最小バージョンなど）。 */
  plugins?: Record<string, PluginDep>
}

/**
 * 通信を許可する先。文字列はホスト名（サブドメインも含む。「com」のようなトップレベルドメイン単体は指定不可）。
 * { setting } は text の設定項目のキーで、その値（URL かホスト名）のホストを許可する。
 */
export type FetchTo = string | { setting: string }

/**
 * item の対象。拡張子・種類は小文字に正規化される。
 * files・links の同じ値を複数のプラグインが指定した場合は、設定で選んだもの（未選択なら後からインストールしたもの）が使われる。
 */
export interface ItemCap {
  /** 受け持つファイルの形式（拡張子）。WASM がサムネイル・詳細・区間データ・波形・アーカイブを処理し、スクリプトが詳細表示・ホバー・埋め込みを描画する。 */
  files?: string[]
  /** 受け持つ URL のホスト名（サブドメインも含む）。WASM の link-thumbnail・link-details・link-excerpt かスクリプトが処理する。 */
  links?: string[]
  /**
   * フォルダ全体を 1 つの素材として扱う拡張フォルダの種類（英小文字・数字・_・-）。ライブラリでは「<プラグイン ID>/<名前>」として保存される。
   * files と同じく WASM がサムネイルを処理し、スクリプトの mount が詳細表示を描画する。表示名とアイコンはスクリプトの kinds に書く。
   */
  kinds?: string[]
  /** 詳細欄に節を足す素材の拡張子。受け持たない形式にも足せる。WASM の applies が対象を決め、inspect がファイルを読む。 */
  inspect?: string[]
}

/** note・folder の対象。 */
export interface Listed {
  /** note はコードブロックの言語名、folder は中に素材を置く拡張フォルダの種類（英小文字・数字・_・-）。 */
  handles: string[]
}

/** 右クリックメニューとフックの対象。拡張子の配列か all（ノートを含む全項目）・files（ノートを除く全ファイル）のいずれか（ノートの拡張子は md）。 */
export type Targets = string[] | 'all' | 'files'

export interface MenuCap {
  handles: Targets
}

export interface HookCap {
  handles: Targets
  on: On[]
}

/** plugin.json の types。 */
export interface Types {
  item?: ItemCap
  note?: Listed
  menu?: MenuCap
  hook?: HookCap
}

/**
 * 設定項目の種類。number は min・max・step、choice は choices、folder は none を指定できる。
 * secret は API のトークンなどに使う文字列。ライブラリでなく端末ごとに OS の資格情報の保管庫に保存し、画面では伏せて表示する。
 * folder はライブラリのフォルダの ID。空文字列は none の選択肢になる。
 */
export type SettingKind = 'toggle' | 'number' | 'text' | 'choice' | 'secret' | 'folder'

/** 設定項目 1 件。プラグイン一覧の設定欄に表示される。 */
export interface SettingDecl {
  key: string
  label: string
  /** 項目の下に表示する補足説明。 */
  help?: string
  kind: SettingKind
  min?: number
  max?: number
  step?: number
  choices?: { value: string; label: string }[]
  /** folder で、空文字列の選択肢に表示する名前。省略すると「フォルダなし」。 */
  none?: string
  /** folder で、選べるフォルダの種類（<プラグイン ID>/<名前>）。null は印のないフォルダ。省略するとすべて。 */
  types?: (string | null)[]
  /** text で、項目の下に幅いっぱいの複数行の入力欄を出す。「既定に戻す」で default に戻せる。 */
  multiline?: boolean
  /** 既定値。kind に合う型（toggle は真偽値、number は数値、text・choice・secret・folder は文字列）で指定する。 */
  default: boolean | number | string
}

/**
 * プラグインが使うモデルなどの大きなファイル 1 つ。アプリ本体がダウンロードし、ハッシュ値を確かめてから置く。
 * ダウンロードはスクリプトの api.models で始め、WASM は models の path で場所を、open で読むためのファイルを受け取る。
 */
export interface ModelDecl {
  /** 置くときのファイル名。英数字・.・_・- で、先頭は英数字。 */
  name: string
  /** https の URL。中身が変わらないよう、版を固定した URL を指定する。 */
  url: string
  /** バイト数。 */
  size: number
  /** SHA-256 のハッシュ値（16 進数）。 */
  sha256: string
}

/**
 * plugin.json の型。WASM は plugin.wasm、スクリプトは script.js（ソースは script.ts）に置く。
 */
export interface Manifest {
  id: string
  name: string
  version: string
  description?: string
  permissions?: Permission[]
  /** api.fetch と WASM の host::fetch・socket::connect で通信を許可する先。WASM は表示の処理のうち URL のもの（link-*）と、call・job・右クリックメニュー・フックの中で通信できる。 */
  fetch?: FetchTo[]
  dependencies?: Deps
  /** 画面（スクリプトの screens）だけのプラグインは空にする。 */
  types: Types
  settings?: SettingDecl[]
  /**
   * アイコンの名前 → パッケージ内の SVG。スクリプトの画面・/ メニューの項目と、WASM の右クリックメニューの icon に名前で指定する。
   * SVG は正方形の viewBox で 16 KB まで。形だけを使い、アプリ本体の文字色で塗る。アプリ本体のアイコン名と同じ名前は指定できない。
   */
  icons?: Record<string, string>
  /**
   * プラグイン自体のアイコン。icons の名前か、アプリ本体のアイコン名。プラグイン一覧・導入の確認・job の進み具合に表示し、
   * 画面・/ メニュー・右クリックメニューの項目の icon を省いたときにも使う。省略時は、一覧と導入の確認では名前の頭文字、ほかは plugin のアイコンになる。
   */
  icon?: string
  /** プラグインが使うモデル。端末にプラグインごとに置き、ライブラリをまたいで共有する。プラグインを削除すると一緒に削除する。 */
  models?: ModelDecl[]
}
