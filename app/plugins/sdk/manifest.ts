/* plugin.json の型定義と検証。 */
import rules from './rules.json' with { type: 'json' }

/**
 * プラグインが持つ機能の種類。plugin.json の types のキー。
 * - format: ファイルの形式（拡張子）。WASM がサムネイル・詳細・区間データ・波形・アーカイブを処理し、スクリプトが詳細表示・ホバー・埋め込みを描画する
 * - link: URL のホスト名。WASM の link-thumbnail・link-details・link-excerpt かスクリプトが処理する
 * - note: ノートのコードブロック（言語名）。WASM の code の render かスクリプトが描画する
 * - page: カスタム画面。スクリプトが描画し、画面から呼ぶ処理を WASM の call、裏で動かす処理を WASM の job が受け持つ
 * - action: 右クリックメニューとフック。WASM の menu・run-menu・hook が処理する
 * - inspect: 素材の詳細欄に足す節と、検索に使う文。WASM の inspect がファイルを読み、スクリプトがあれば節を描画する
 * - folder: フォルダの素材と拡張フォルダの種類。format と同じく WASM がサムネイルを処理し、スクリプトの mount が詳細表示を描画する。表示名とアイコンはスクリプトの kinds に書く
 */
export type Type = 'format' | 'link' | 'note' | 'page' | 'action' | 'inspect' | 'folder'

/**
 * action が動くとき。
 * - menu: 右クリックメニューから選んだとき
 * - added: 取り込み時（右クリックメニューで作成したノートや追加した素材を含む）
 * - changed: 内容変更時（ノートは編集後に画面を離れたとき、ファイルは外部での変更を検出したとき）
 * - edited: 名前・タグ・フォルダの変更時
 *
 * フック内で行われた変更に対してはフックは再実行されない。
 */
export type On = 'menu' | 'added' | 'changed' | 'edited'

/**
 * 機能に許可するコアの操作の権限。指定していない権限の操作は使用できず、その操作の WIT の interface を import する WASM は読み込まれない。
 * format・folder・inspect は read.asset を指定しなくても使用できる。作る（create.*）権限は action と page に、書き換える（write.*）・外に出す（export.*）権限は action にだけ指定できる。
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

/** 依存関係の設定。optional でない依存を満たさない機能は使用されない。 */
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

/** 機能 1 つの設定。 */
export interface Capability {
  /**
   * 扱う対象。format・inspect は拡張子、link はホスト名（サブドメインも含む）、note はコードブロックの言語名、
   * action は拡張子の配列か all（ノートを含む全項目）・files（ノートを除く全ファイル）のいずれか（ノートの拡張子は md）、
   * folder は拡張フォルダの種類の名前（英小文字・数字・_・-）。ライブラリでは「<プラグイン ID>/<名前>」として保存される。
   * 拡張子と言語名は小文字に正規化される。format・link・note の同じ値を複数のプラグインが指定した場合は、設定で選んだもの（未選択なら後からインストールしたもの）が使われる。
   */
  handles?: string[] | 'all' | 'files'
  /** action が動くとき。 */
  on?: On[]
  permissions?: Permission[]
  /**
   * api.fetch と WASM の host::fetch・socket::connect で通信を許可する先。
   * WASM の host::fetch・socket::connect は link・action・page の中でだけ使用できる。
   */
  fetch?: FetchTo[]
  dependencies?: Deps
  /** folder で、中に素材を置く拡張フォルダの種類（handles のうちのもの）。ほかの種類はフォルダ全体を 1 つの素材として扱う。 */
  assets?: string[]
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
  /** 機能の種類 → 機能の設定。 */
  types: Partial<Record<Type, Capability>>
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

/** types のキーの一覧。 */
export const TYPES: readonly string[] = rules.types

/** permissions に指定可能な値の一覧。 */
export const PERMISSIONS: readonly string[] = rules.permissions

const ON: readonly string[] = ['menu', 'added', 'changed', 'edited'] satisfies On[]

/** t の permissions に書ける権限か。src-tauri/core/src/plugin/mod.rs の Type::allows と合わせる。 */
const allows = (t: string, p: string) =>
  t === 'action' ||
  (t === 'page' && p.startsWith('create.')) ||
  !['create.', 'write.', 'export.'].some((x) => p.startsWith(x))

/**
 * アプリ本体の読み込み時と同じ規則（rules.json）で plugin.json を検証する。
 */
export function checkManifest(m: Manifest): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (!new RegExp(rules.id).test(m.id)) errors.push(`プラグイン ID「${m.id}」の形式が正しくありません`)
  const types = Object.entries(m.types ?? {})
  if (!types.length) errors.push(`types に ${TYPES.join('・')} のいずれかを指定してください`)
  for (const [t, c] of types) {
    if (!TYPES.includes(t)) {
      errors.push(`types の「${t}」は無効です（${TYPES.join('・')} のいずれかを指定してください）`)
      continue
    }
    const h = c.handles
    if (t === 'action') {
      if (!Array.isArray(h) && h !== 'all' && h !== 'files')
        errors.push('action の handles には、拡張子の配列または all・files を指定してください')
      if (!c.on?.length) errors.push('action の on に menu・added・changed・edited のいずれかを指定してください')
      for (const o of c.on ?? [])
        if (!ON.includes(o))
          errors.push(`action の on の「${o}」は無効です（menu・added・changed・edited のいずれかを指定してください）`)
    } else {
      if (c.on) errors.push(`${t} に on は指定できません（action にだけ指定できます）`)
      if (t !== 'page') {
        if (!Array.isArray(h)) errors.push(`${t} の handles には配列を指定してください`)
        else if (!h.length) errors.push(`${t} の handles が空です`)
      }
    }
    const reserved: readonly string[] = (rules.reserved as Record<string, string[]>)[t] ?? []
    for (const v of Array.isArray(h) ? h : []) {
      if (reserved.includes(v.toLowerCase()))
        warnings.push(`${t} の handles の「${v}」は予約されているため使用できません`)
      if (t === 'note' && !new RegExp(rules.codeLang).test(v))
        errors.push(`note の handles の「${v}」に空白や \` は使用できません`)
      if (t === 'folder' && !new RegExp(rules.folderKind).test(v))
        errors.push(`folder の handles の「${v}」は無効です（英小文字・数字・_・- で、先頭は英小文字か数字）`)
      if (t !== 'link' && v !== v.toLowerCase()) warnings.push(`${t} の handles の「${v}」は小文字として扱われます`)
    }
    if (c.assets?.length && t !== 'folder') errors.push(`${t} に assets は指定できません（folder にだけ指定できます）`)
    else
      for (const v of c.assets ?? [])
        if (!(Array.isArray(h) ? h : []).some((x) => x.toLowerCase() === v.toLowerCase()))
          errors.push(`folder の assets の「${v}」が handles にありません`)
    for (const x of c.permissions ?? [])
      if (!PERMISSIONS.includes(x))
        errors.push(
          `${t} の permissions の「${x}」は無効です（${PERMISSIONS.join('・')} のいずれかを指定してください）`,
        )
      else if (!allows(t, x))
        errors.push(
          `${t} の permissions に「${x}」は指定できません（create.* は action と page に、write.*・export.* は action にだけ指定できます）`,
        )
    for (const f of c.fetch ?? [])
      if (typeof f !== 'string') {
        if (!m.settings?.some((s) => s.key === f.setting && s.kind === 'text'))
          errors.push(`${t} の fetch の設定「${f.setting}」は settings の text の項目ではありません`)
      } else if (!new RegExp(rules.fetchHost).test(f.replace(/\.+$/, '').toLowerCase()))
        errors.push(`${t} の fetch の「${f}」は無効です（「example.com」のようにドメイン名を指定してください）`)
  }
  for (const [name, file] of Object.entries(m.icons ?? {})) {
    if (!name.trim()) errors.push('icons の名前が空です')
    if (!/\.svg$/i.test(file) || /^([a-z]:|[/\\])/i.test(file) || file.split(/[/\\]/).includes('..'))
      errors.push(`icons の「${name}」は無効です（パッケージ内の .svg ファイルを指定してください）`)
  }
  const names = new Set<string>()
  for (const d of m.models ?? []) {
    if (!new RegExp(rules.modelName).test(d.name) || d.name.endsWith('.part'))
      errors.push(`models の name「${d.name}」は無効です（英数字・.・_・- のファイル名で、先頭は英数字）`)
    else if (!d.url?.startsWith('https://')) errors.push(`models の「${d.name}」の url は https:// で始めてください`)
    else if (!/^[0-9a-f]{64}$/i.test(d.sha256 ?? ''))
      errors.push(`models の「${d.name}」の sha256 には 64 桁の 16 進数を指定してください`)
    else if (!Number.isInteger(d.size) || d.size < 1)
      errors.push(`models の「${d.name}」の size には 1 以上を指定してください`)
    else if (names.has(d.name)) errors.push(`models の「${d.name}」が重複しています`)
    names.add(d.name)
  }
  const keys = new Set<string>()
  for (const s of m.settings ?? []) {
    if (!s.key?.trim()) errors.push('settings の key が空です')
    else if (keys.has(s.key)) errors.push(`settings の「${s.key}」が重複しています`)
    keys.add(s.key)
    if (s.kind === 'choice' && !s.choices?.length) errors.push(`settings の「${s.key}」の choices が空です`)
    const ok =
      s.kind === 'toggle'
        ? typeof s.default === 'boolean'
        : s.kind === 'number'
          ? typeof s.default === 'number'
          : s.kind === 'choice'
            ? !!s.choices?.some((c) => c.value === s.default)
            : typeof s.default === 'string'
    if (!ok) errors.push(`settings の「${s.key}」の default が kind に合っていません`)
  }
  return { errors, warnings }
}
