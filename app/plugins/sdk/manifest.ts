/* plugin.json の型定義と検証。 */
import rules from './rules.json' with { type: 'json' }

/** プラグインが持つ機能の種類。plugin.json の types のキー。 */
export type Type = 'item'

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
  /** 受け持つファイルの形式（拡張子）。WASM がサムネイル・詳細・区間データ・波形・アーカイブを処理する。 */
  files?: string[]
  /** 受け持つ URL のホスト名（サブドメインも含む）。WASM の link-thumbnail・link-details・link-excerpt が処理する。 */
  links?: string[]
  /**
   * フォルダ全体を 1 つの素材として扱う拡張フォルダの種類（英小文字・数字・_・-）。ライブラリでは「<プラグイン ID>/<名前>」として保存される。
   * files と同じく WASM がサムネイルを処理する。
   */
  kinds?: string[]
  /** 詳細欄に節を足す素材の拡張子。受け持たない形式にも足せる。WASM の applies が対象を決め、inspect がファイルを読む。 */
  inspect?: string[]
}

/** plugin.json の types。 */
export interface Types {
  item?: ItemCap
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

/** plugin.json の型。WASM は plugin.wasm に置く。 */
export interface Manifest {
  id: string
  name: string
  version: string
  description?: string
  /** WASM の host::fetch で通信を許可する先。WASM は URL の処理（link-*）の中で通信できる。 */
  fetch?: FetchTo[]
  dependencies?: Deps
  types: Types
  settings?: SettingDecl[]
  /** アイコンの名前 → パッケージ内の SVG。SVG は正方形の viewBox で 16 KB まで。形だけを使い、アプリ本体の文字色で塗る。 */
  icons?: Record<string, string>
  /** プラグイン自体のアイコン。icons の名前か、アプリ本体のアイコン名。省略時は名前の頭文字になる。 */
  icon?: string
}

/** types のキーの一覧。 */
export const TYPES: readonly string[] = rules.types

/** 欄の名前（問題の文に使う）と、予約された値を探すときの rules.json の reserved のキー。 */
const SLOTS = [
  ['files', 'item の files'],
  ['links', 'item の links'],
  ['kinds', 'item の kinds'],
  ['inspect', 'item の inspect'],
] as const

type Slot = (typeof SLOTS)[number][0]

const slotValues = (m: Manifest, s: Slot): string[] => {
  const v = m.types?.item?.[s]
  return Array.isArray(v) ? v : []
}

/**
 * アプリ本体の読み込み時と同じ規則（rules.json）で plugin.json を検証する。src-tauri/core/src/plugin/mod.rs の check と合わせる。
 */
export function checkManifest(m: Manifest): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (!new RegExp(rules.id).test(m.id)) errors.push(`プラグイン ID「${m.id}」の形式が正しくありません`)
  for (const t of Object.keys(m.types ?? {}))
    if (!TYPES.includes(t))
      errors.push(`types の「${t}」は無効です（${TYPES.join('・')} のいずれかを指定してください）`)
  if (m.types?.item && !SLOTS.some(([s]) => slotValues(m, s).length))
    errors.push('item に files・links・kinds・inspect のいずれかを指定してください')
  const reserved = rules.reserved as Record<string, string[]>
  for (const [s, name] of SLOTS) {
    const seen = new Set<string>()
    for (const v of slotValues(m, s)) {
      const key = s === 'links' ? v.replace(/\.+$/, '').toLowerCase() : v.toLowerCase()
      if (reserved[s]?.includes(key)) warnings.push(`${name} の「${v}」は予約されているため使用できません`)
      if (s !== 'links' && v !== key) warnings.push(`${name} の「${v}」は小文字として扱われます`)
      if (s === 'kinds' && !new RegExp(rules.folderKind).test(v))
        errors.push(`${name} の「${v}」は無効です（英小文字・数字・_・- で、先頭は英小文字か数字）`)
      else if (seen.has(key)) errors.push(`「${v}」が ${name} に重複して指定されています`)
      seen.add(key)
    }
  }
  for (const f of m.fetch ?? [])
    if (typeof f !== 'string') {
      if (!m.settings?.some((s) => s.key === f.setting && s.kind === 'text'))
        errors.push(`fetch の設定「${f.setting}」は settings の text の項目ではありません`)
    } else if (!new RegExp(rules.fetchHost).test(f.replace(/\.+$/, '').toLowerCase()))
      errors.push(`fetch の「${f}」は無効です（「example.com」のようにドメイン名を指定してください）`)
  for (const [name, file] of Object.entries(m.icons ?? {})) {
    if (!name.trim()) errors.push('icons の名前が空です')
    if (!/\.svg$/i.test(file) || /^([a-z]:|[/\\])/i.test(file) || file.split(/[/\\]/).includes('..'))
      errors.push(`icons の「${name}」は無効です（パッケージ内の .svg ファイルを指定してください）`)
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
