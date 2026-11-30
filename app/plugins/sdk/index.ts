/*
 * プラグイン作成用の型定義とヘルパー。plugin.json の型とスクリプトに渡される API を定義する。
 * 元ファイルは app/plugins/sdk/ にあり、テンプレートの patchouli/ は scripts/plugin-template.ts でコピーされる。
 * スクリプトからは `@patchouli/plugin` として import する（ビルド時は cli.ts、型チェック時は tsconfig の paths で解決される）。
 * solid-js・@solidjs/web など shared.ts に挙げたモジュールはビルド時にアプリ本体の読み込んだものへの参照に書き換わる。
 *
 * スクリプトはアプリ本体と同じドキュメント上で描画されるため、Token に挙げた本体の CSS 変数を使用できる。ほかの変数は予告なく変わる。
 * mount・embed・screens・code・covers・inspect の描画領域内では標準の HTML 要素にアプリ本体のスタイルが適用される。
 * - button・input・select・textarea などにアプリ本体と同じスタイルが付く（プラグイン側の CSS で上書き可能）
 * - select をクリックするとアプリ本体のカスタムドロップダウンが開き、選択時は標準の select と同様に value の更新と input・change イベントの発火が行われる
 * - data-tip 属性を付けた要素にはアプリ本体のツールチップが表示される
 * 独自のスタイルは .module.css に書いて import する。build がクラス名をほかのプラグインや本体と重ならない名前にして script.js に入れ、
 * アプリ本体がスクリプトを読み込むときに画面に入れる。.module.css の型の宣言は css.d.ts にあり、tsconfig の include に足して使う。
 */

import type { Host, IconName } from '@patchouli/ui'

/**
 * 描画領域がある窓。描画する関数の第 3 引数にいまの窓を返す関数（`() => Host`）が渡される。タブを別のウィンドウに出すと変わる。
 * `@patchouli/ui` のポップオーバーやダイアログをその窓に出すには、描く根を `<HostProvider value={host}>` で包む。
 */
export type { Host }

export type SettingValue = boolean | number | string

/**
 * アイコンの名前。plugin.json の icons に書いた名前ならそのアイコン、なければアプリ本体のアイコン（`IconName`）。
 * どちらにもない名前はプラグイン自体のアイコン（plugin.json の icon）になり、プラグインのログに出る。
 */
export type IconKey = IconName | (string & {})

/** JSON として扱える値。 */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

/** スクリプトと WASM の SVG から使用できる本体の CSS 変数。`var(${token})` のように使う。 */
export type Token =
  | '--paper'
  | '--card'
  | '--side'
  | '--ink'
  | '--ink-2'
  | '--ink-3'
  | '--muted'
  | '--faint'
  | '--disabled'
  | '--line'
  | '--line-strong'
  | '--accent'
  | '--accent-soft'
  | '--accent-ink'
  | '--danger'
  | '--ok'
  | '--hover'
  | '--shadow-popover'
  | '--shadow-dialog'
  | '--scrim'
  | '--radius-sm'
  | '--radius-md'
  | '--radius-lg'
  | '--radius-full'
  | `--space-${2 | 4 | 6 | 8 | 12 | 16 | 24 | 32 | 48}`
  | '--h-sm'
  | '--h-md'
  | `--fs-${'tiny' | 'meta' | 'control' | 'body' | 'title' | 'name' | 'display'}`
  | '--f-sans'
  | '--f-mono'
  | `--base0${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 'a' | 'b' | 'c' | 'd' | 'e' | 'f'}`
  | '--dur-fast'
  | '--dur'
  | '--ease'

export type * from './manifest.ts'
export type * from './ops.ts'

import type { OpFolder, OpPlace, OpRef, Ops } from './ops.ts'

/** スクリプトに渡される素材情報。 */
export interface Item {
  id: string
  name: string
  /** 拡張子（小文字）。 */
  ext: string
  /** 実ファイルの URL。fetch や img・video の src にそのまま使用できる（環境によっては未定義）。 */
  url?: string
}

/**
 * プラグインごとの型定義。definePlugin に型引数として渡すと call・jobs と settings に型が付く。
 * - methods: WASM の call で呼び出せる関数（名前 → 関数型、引数は 0 個または 1 個）。引数と戻り値は JSON として受け渡される
 * - pages: WASM の page-call で呼び出せる関数。書き方は methods と同じ
 * - jobs: WASM の job の名前 → 関数型（引数は 0 個または 1 個）。引数は JSON として渡される
 * - settings: 設定のキー → 値の型。plugin.json の settings の key と合わせる
 */
export interface PluginTypes {
  methods?: object
  pages?: object
  jobs?: object
  settings?: object
}

/** 型指定なしの call。 */
export type AnyMethods = Record<string, (args?: unknown) => unknown>

type MethodsOf<T> = T extends { methods: infer M extends object } ? M : AnyMethods
type PagesOf<T> = T extends { pages: infer M extends object } ? M : AnyMethods
type JobsOf<T> = T extends { jobs: infer M extends object } ? M : AnyMethods
type SettingsOf<T> = T extends { settings: infer S extends object } ? S : Record<string, SettingValue>
type ArgsOf<F> = F extends (...args: infer A) => unknown ? A : never
type ResultOf<F> = F extends (...args: never[]) => infer R ? Awaited<R> : never

/** WASM の call を呼び出すインターフェース。 */
export interface Caller<M extends object = AnyMethods> {
  /** WASM の call を呼び出す。引数は JSON に変換して渡し、戻り値の JSON をパースして返す（空文字列なら undefined）。 */
  call<K extends keyof M & string>(method: K, ...args: ArgsOf<M[K]>): Promise<ResultOf<M[K]>>
}

/** どのスクリプトの API にもある部分。ライブラリの操作（Ops）と、プラグインの設定・保存データ。 */
export interface OwnApi<T extends PluginTypes = PluginTypes> extends Ops {
  /** 現在の設定値を取得する。secret の値も含む。 */
  settings(): Promise<SettingsOf<T>>
  setSetting<K extends keyof SettingsOf<T> & string>(key: K, value: SettingsOf<T>[K]): Promise<void>
  /** ライブラリごとに保存されたプラグイン固有データを取得する（WASM の get-data と共通）。未保存の場合は undefined。 */
  getData(key: string): Promise<string | undefined>
  /** データを保存する。value を省略すると削除される。 */
  setData(key: string, value?: string): Promise<void>
}

/** 素材 1 件に対してスクリプトに渡される API。 */
export interface Api<T extends PluginTypes = PluginTypes> extends Caller<MethodsOf<T>>, OwnApi<T> {
  item: Item
  /** ファイル内容を offset から最大 length バイト読み取る（1 回につき最大 16 MB）。末尾付近では短くなる。 */
  read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>>
  /**
   * 依存プラグイン（plugin.json の dependencies の plugins）の WASM を呼び出す。M は対象プラグインの methods。
   * 対象プラグインが有効かつ最小バージョンを満たしている場合のみ呼び出し可能。
   */
  plugin<M extends object = AnyMethods>(id: string): Caller<M>
}

/** ファイルの詳細欄に追加する 1 行。 */
export interface Detail {
  label: string
  value: string
}

/** api.fetch で送るもの。method の省略時は GET。GET では body を送れない。 */
export interface FetchInit {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  headers?: Record<string, string>
  body?: string | Uint8Array
  /** 送信開始から受信完了までの時間の上限（ミリ秒）。省略時は 20 秒。10 分を超える値は 10 分として扱う。 */
  timeout?: number
}

/** api.fetch のレスポンス。url はリダイレクト解決後の URL。 */
export interface Fetched {
  status: number
  url: string
  /** Content-Type。 */
  type?: string
  /** 名前は小文字。同じ名前が複数あれば「, 」でつなぐ。 */
  headers: Record<string, string>
  body: Uint8Array<ArrayBuffer>
}

/**
 * URL 用の API。fetch はアプリ本体経由で通信するため CORS の制限を受けない。
 * 通信先は plugin.json の types の fetch に指定したホスト名に制限される（最大 16 MB）。
 */
export interface LinkApi<T extends PluginTypes = PluginTypes> extends OwnApi<T> {
  url: string
  fetch(url: string, init?: FetchInit): Promise<Fetched>
}

/** plugin.json の link の handles に書いたホスト名の URL を描画する実装。サムネイル・詳細欄・区間データは WASM の link-thumbnail・link-details・link-excerpt が作る。 */
export interface LinkModule<T extends PluginTypes = PluginTypes> {
  /** 詳細表示を描画する。戻り値の関数は画面を閉じるときに呼ばれる。 */
  mount?(el: HTMLElement, api: LinkApi<T>, host: () => Host): void | (() => void)
  /** ショートカットのサムネイルにカーソルを合わせたときのホバー表示を描画する。戻り値の関数はカーソルが離れたときに呼ばれる。 */
  hover?(el: HTMLElement, api: LinkApi<T>, host: () => Host): void | (() => void)
  /** ノートへの埋め込み表示を描画する。ショートカットの埋め込みと URL の直接埋め込みの両方で使われる。 */
  embed?(el: HTMLElement, api: LinkApi<T>, host: () => Host): void | (() => void)
}

/** WASM の code の render が返す描画結果。svg は SVG 文字列、png は PNG バイト列。 */
export type CodeImage = { svg: string } | { png: Uint8Array<ArrayBuffer> }

/**
 * ノートのコードブロック 1 件に対する API。fetch は LinkApi と同様に plugin.json の types の fetch に指定したホストへのみ通信可能。
 */
export interface CodeApi<T extends PluginTypes = PluginTypes> extends OwnApi<T> {
  /** ``` の直後に指定された言語名（小文字）。 */
  lang: string
  /** コードブロックの中身（囲みの ``` の行を除く）。 */
  readonly source: string
  /** コードブロックの中身を書き換える。呼び出すと update（未定義なら render）が再度呼ばれる。 */
  setSource(source: string): void
  /** WASM の code の render を現在の source で呼び出す。plugin.wasm が code を export していない場合は失敗する。 */
  wasm(): Promise<CodeImage>
  fetch(url: string, init?: FetchInit): Promise<Fetched>
}

/** plugin.json の note の handles に書いた言語のコードブロック描画モジュール。 */
export interface CodeModule<T extends PluginTypes = PluginTypes> {
  /**
   * el 内に描画する。el の幅は本文の幅になり、高さは描画内容に合わせて決まる。戻り値の関数は破棄時に呼ばれる。
   * el 内のクリックやキー入力はノートエディタ側には伝播しない。
   */
  render(el: HTMLElement, api: CodeApi<T>, host: () => Host): void | (() => void)
  /**
   * 内容が変更されたとき（エディタでの編集時や setSource の呼び出し後）に表示を更新する。api.source で最新の内容を取得できる。
   * 省略した場合は render が返したクリーンアップ関数を実行してから再度 render が呼ばれる。
   */
  update?(el: HTMLElement, api: CodeApi<T>): void
}

/** 項目のメタデータ。 */
export interface ItemMeta {
  /** 素材のメモ。 */
  memo: string
  /** 取得元のページなどの URL。 */
  url?: string
}

/** 画面 API に渡されるライブラリの項目情報。 */
export interface LibraryItem {
  id: string
  /** ノートなら true、素材なら false。 */
  note: boolean
  name: string
  /** 拡張子（小文字）。 */
  ext: string
  project: OpRef | null
  /** id は openGroup や items.list の group と同じもの。 */
  group: OpRef | null
  tags: string[]
  /** ノートの本文を平文にした先頭（400 文字まで）。本文は api.notes.read で読む。 */
  excerpt?: string
  /** ノートの本文にあるリンクと埋め込みのリンク先の ID。本文では、リンクは [名前](patchouli:<id>)、埋め込みは ![名前](patchouli:<id>) と書く。 */
  links?: string[]
  /** 項目のメタデータ。 */
  meta: ItemMeta
  /** 更新日時（ミリ秒）。 */
  mtime?: number
  pinned: boolean
  /** 縦横比（幅 / 高さ）。 */
  ratio: number
  /** サムネイルの URL（未生成の場合は undefined）。 */
  thumb?: string
  /** 実ファイルの URL（ノートには存在しない）。 */
  url?: string
}

/** 項目や画面を開く際のオプション。 */
export interface OpenOptions {
  /** 新しいタブで開く。 */
  newTab?: boolean
  /** 今のタブの上に重ねて表示（Peek）で開く。newTab より優先する。 */
  peek?: boolean
}

/** プラグインの画面を開く際のオプション。 */
export interface ScreenOptions extends OpenOptions {
  /** 開いた画面の api.targets() に渡す項目の ID。 */
  targets?: string[]
  /** 開いた画面の api.state() に渡す値。開いているタブと一緒に保存され、アプリを開き直しても渡される。 */
  state?: Json
}

/** api.pickItems のオプション。 */
export interface PickOptions {
  /** 選べる素材の拡張子（小文字）。省略するとすべての素材。 */
  exts?: string[]
  /** 入力欄に表示する案内。省略時は「素材を検索」。 */
  title?: string
  /** 複数の素材を選べるようにする。クリックと Enter で選択を切り替え、Ctrl Enter かパレットの下の「N 件を選択」で決める。 */
  multiple?: boolean
}

/** 通知のオプション。 */
export interface ToastOptions {
  /** 省略すると info。 */
  level?: ToastLevel
  /** 通知に置くボタン。押すと run を呼んで通知を閉じる。 */
  action?: { label: string; run: () => void }
}

/** job の状態。 */
export type JobState = 'waiting' | 'running' | 'done' | 'failed' | 'stopped'

/** job 1 件。 */
export interface Job {
  id: number
  name: string
  /** jobs.start に渡した列の名前。既定の列ならない。 */
  lane?: string
  state: JobState
  /** 進み具合（0〜1）。WASM の task の progress で渡したもの。 */
  value?: number
  /** WASM の task の progress で渡した文。 */
  text: string
  /** WASM の task の progress で渡した途中の画像の data URL。動いているあいだだけ持つ。 */
  preview?: string
  /** WASM の job の run が返した文。 */
  result?: string
  error?: string
  /** job の中で取り込んだ項目の ID。 */
  items: string[]
}

/** job を始める際のオプション。 */
export interface JobOptions {
  /**
   * 入れる列の名前。英数字と「-」「_」で 32 文字まで、先頭は英数字。省略すると既定の列。
   * job は列ごとに 1 つずつ順に動き、列どうしは同時に動く。待っているか動いている job を持てる列は、既定の列を含めて 4 つまで。
   */
  lane?: string
  /** WASM に渡す項目の ID。WASM は task の targets で受け取る。中身を読むには、素材は read.asset、ノートは read.note の権限が要る。 */
  items?: string[]
}

/** WASM の job を動かす API。job はプラグインの列ごとに 1 つずつ順に動く。 */
export interface Jobs<J extends object = AnyMethods> {
  /** job を列の待ち行列に入れ、ID を返す。args は JSON に変換して渡す。job で作ったものは place に置く（省略時は所属なし）。 */
  start<K extends keyof J & string>(
    name: K,
    args?: ArgsOf<J[K]>[0],
    place?: OpPlace,
    opts?: JobOptions,
  ): Promise<number>
  /** 待っている job は外し、動いている job には止めるよう頼む。 */
  stop(id: number): Promise<void>
  /** このプラグインの job。古いものから。終わったものは列ごとに新しい 20 件まで。 */
  list(): Promise<Job[]>
  /** job の状態が変わったときに呼ばれるリスナーを登録する。戻り値の関数で解除する。 */
  onChange(fn: (jobs: Job[]) => void): () => void
}

/** plugin.json の models に書いたファイル 1 つ。 */
export interface ModelFile {
  name: string
  /** バイト数。 */
  size: number
  /** ダウンロードし終えた。 */
  installed: boolean
}

/** plugin.json の models の状態。 */
export interface ModelsState {
  files: ModelFile[]
  /** これからダウンロードするバイト数。途中まで読んだ分を引く。0 ならすべてそろっている。 */
  need: number
  downloading: boolean
  /** ダウンロード中の、いま読んでいるファイルの進み具合（バイト数）。 */
  progress?: { file: string; done: number; total: number }
}

/**
 * plugin.json の models に書いたファイルをダウンロードする API。ファイルは端末にプラグインごとに置き、ライブラリをまたいで共有する。
 * WASM は commands の model-path で場所を受け取る。
 */
export interface Models {
  state(): Promise<ModelsState>
  /** ないものをダウンロードする。終わると解決し、失敗したときと cancel で止めたときは reject する。途中で止めたものは次は続きから読む。 */
  download(): Promise<void>
  cancel(): Promise<void>
  /** 状態が変わったときに呼ばれるリスナーを登録する。ダウンロード中は進み具合が変わるたびに呼ぶ。戻り値の関数で解除する。 */
  onChange(fn: (state: ModelsState) => void): () => void
}

/** page の WASM を呼び出す API。plugin.json の page と、plugin.wasm の page-call・job の export が必要。 */
export interface PageApi<T extends PluginTypes = PluginTypes> {
  /** WASM の page-call を呼び出す。引数は JSON に変換して渡し、戻り値の JSON をパースして返す（空文字列なら undefined）。 */
  call<K extends keyof PagesOf<T> & string>(method: K, ...args: ArgsOf<PagesOf<T>[K]>): Promise<ResultOf<PagesOf<T>[K]>>
  jobs: Jobs<JobsOf<T>>
  models: Models
  /** このプラグインの画面を開く。 */
  openScreen(id: string, opts?: ScreenOptions): void
  /** 拡張フォルダの ID（folders.list の id）で、拡張フォルダのページを開く。 */
  openFolder(id: string, opts?: OpenOptions): void
  /** このプラグインの WASM の inspect が項目 id について返したもの。返していなければ undefined。plugin.json の inspect が必要。 */
  inspection(id: string): Promise<Inspection | undefined>
  /** アプリ本体の通知を表示する。 */
  toast(message: string, opts?: ToastOptions): void
  /** アプリ本体の素材選びのパレットを開き、選んだ素材の ID を選んだ順に返す（multiple でなければ 1 件）。閉じたときは空配列。 */
  pickItems(opts?: PickOptions): Promise<string[]>
}

/** 通知の重要度。色とアイコンが変わる。info と success は 4 秒で閉じ、warning と error は閉じるまで残る。 */
export type ToastLevel = 'info' | 'success' | 'warning' | 'error'

/** WASM の inspect が返したもの。 */
export interface Inspection {
  rows: Detail[]
  data?: string
}

/** カスタム画面用の API。 */
export interface ScreenApi<T extends PluginTypes = PluginTypes> extends OwnApi<T>, PageApi<T> {
  /** 右クリックメニューから開いた際に選択されていた項目。メニュー以外から開いた場合は空配列。 */
  targets(): LibraryItem[]
  /** 拡張フォルダを開いてこの画面が開いたときの、そのフォルダ（名前を変えると新しい名前になる）。それ以外の経路では undefined。 */
  folder(): OpFolder | undefined
  /** 開いている拡張フォルダの中のファイルが変わったときに呼ばれるリスナーを登録する。folders.write で書いたときも呼ばれる。戻り値の関数で解除する。 */
  onFolderChange(fn: () => void): () => void
  /** 拡張フォルダの一覧が変わったとき（作成・名前の変更・削除・表紙・中の変化）に呼ばれるリスナーを登録する。種類は問わない。folders.list で読み直す。戻り値の関数で解除する。 */
  onFoldersChange(fn: () => void): () => void
  /** プロジェクトの右クリックメニューから開いた際のプロジェクト。それ以外の経路では undefined。 */
  project(): OpRef | undefined
  /** openScreen の state で渡された値。渡されていなければ undefined。 */
  state(): Json | undefined
  /** 現在のライブラリ内の全項目。 */
  libraryItems(): LibraryItem[]
  item(id: string): LibraryItem | undefined
  /** 項目の追加・変更・削除時に呼ばれるリスナーを登録する。戻り値の関数で解除する。 */
  onChange(fn: () => void): () => void
  open(id: string, opts?: OpenOptions): void
  openTag(tag: string, opts?: OpenOptions): void
  /** プロジェクトの ID（items.list の project や projects.list の projects の id）で開く。 */
  openProject(id: string, opts?: OpenOptions): void
  /** グループの ID（items.list の group や projects.list の groups の id）で開く。 */
  openGroup(id: string, opts?: OpenOptions): void
  /** 画面の上の帯に置く要素の入れ物。meta は画面の名前の横、tools は右端。帯のない所では表示されない。 */
  band: { meta: HTMLElement; tools: HTMLElement }
  /** サイドバーの「画面ごとの表示」に置く要素の入れ物。子の要素があるあいだだけ選べる。サイドバーのない所では表示されない。 */
  side: HTMLElement
}

/** アプリ本体に追加するカスタム画面 1 つ。「すべて」「プロジェクト」「タグ」と並ぶアプリとしてサイドバーの上段に置き、コマンドからも開ける。plugin.json の page の type が必要。 */
export interface ScreenModule<T extends PluginTypes = PluginTypes> {
  /** アプリのツールチップやタブに表示する名前。 */
  label: string
  /** アプリ（サイドバー）・タブ・コマンドに表示するアイコン。省略時はプラグイン自体のアイコン（plugin.json の icon）になる。 */
  icon?: IconKey
  /** アプリ（サイドバー上段のアイコン）・コマンド・起動時に開くアプリの選択肢に表示するか（省略時は true）。false の画面は右クリックメニューなどから開く。 */
  app?: boolean
  /** タブで開けるか（省略時は true）。false の画面はタブの列に入れず、アプリと同じく画面を 1 つだけ持つ。開くたびに作り直し、新しいタブや重ねて表示で開く指定は無視する。 */
  tab?: boolean
  /** プロジェクトの右クリックメニューに出す項目名。選ぶとこの画面を開き、api.project() でプロジェクトを受け取る。 */
  project?: string
  /**
   * 拡張フォルダの種類の名前（plugin.json の folder の handles）。その種類の拡張フォルダを開くとこの画面が開き、api.folder() で受け取る。
   * label と icon は、その種類の表示名とアイコンにも使う。folder を書いた画面は、app を省くと false になる。
   */
  folder?: string
  /** el 内に画面を描画する。el は画面全体の領域を持ち、溢れた内容はスクロール可能になる。戻り値の関数は画面を閉じるときに呼ばれる。 */
  mount(el: HTMLElement, api: ScreenApi<T>, host: () => Host): void | (() => void)
}

/** プロジェクトの概要欄に配置されたカード 1 枚に対する API。 */
export interface CoverApi<T extends PluginTypes = PluginTypes> extends OwnApi<T>, PageApi<T> {
  /** カードを置いたプロジェクト（名前を変えると新しい名前になる）。 */
  readonly project: OpRef
  /** カードの ID。同じ概要欄に同種のカードを複数配置した際の識別に使える。 */
  id: string
  /** カードに保存された JSON 値（未保存なら undefined）。 */
  readonly value: Json | undefined
  /** カードに JSON 値を保存する。value 省略時は削除される。カード自体が削除された際も消去される。 */
  setValue(value?: Json): void
  /** 「概要を編集」モード中かどうか。 */
  readonly editing: boolean
  /** 編集モードの開始・終了時に呼ばれるリスナーを登録する。戻り値の関数で解除する。 */
  onEditing(fn: (editing: boolean) => void): () => void
  /** プロジェクトの全項目（サブフォルダ内を含む）。 */
  projectItems(): LibraryItem[]
  /** 対象項目またはカードの保存値が変更されたときに呼ばれるリスナーを登録する。戻り値の関数で解除する。 */
  onChange(fn: () => void): () => void
  /** 拡張フォルダの一覧が変わったとき（作成・名前の変更・削除・表紙・中の変化）に呼ばれるリスナーを登録する。種類は問わない。folders.list で読み直す。戻り値の関数で解除する。 */
  onFoldersChange(fn: () => void): () => void
  open(id: string, opts?: OpenOptions): void
  openTag(tag: string, opts?: OpenOptions): void
}

/** プロジェクトの概要欄に追加するカード 1 種類。plugin.json の page の type が必要。 */
export interface CoverModule<T extends PluginTypes = PluginTypes> {
  /** カードの見出しと「セクションを追加」メニューに表示する名前。 */
  label: string
  /** 「セクションを追加」メニューで名前の下に表示する補足説明。 */
  note?: string
  /** 1 つの概要欄に複数配置できるか（省略時は false）。 */
  multiple?: boolean
  /** el 内にカードを描画する。el の幅は概要欄の幅になり、高さは描画内容に合わせて決まる。戻り値の関数は破棄時に呼ばれる。 */
  mount(el: HTMLElement, api: CoverApi<T>, host: () => Host): void | (() => void)
}

/** ノートの / メニューに追加する項目。plugin.json の note の type が必要。 */
export interface SlashItem {
  /** メニューに表示する名前。 */
  label: string
  /** 省略時はプラグイン自体のアイコン（plugin.json の icon）になる。 */
  icon?: IconKey
  /** / メニューの絞り込みで名前のほかに一致させる検索語（空白区切り）。 */
  keys?: string
  /** 挿入するテキスト。カーソル行が空ならその行に、文字があれば次の段落として挿入し、$0 の位置にカーソルを置く。 */
  insert: string
}

/** 素材の詳細欄の節に対する API。call と jobs を使うには、plugin.json の page も必要。 */
export interface InspectApi<T extends PluginTypes = PluginTypes> extends OwnApi<T>, PageApi<T> {
  item: Item
  /** WASM の inspect が返した rows。 */
  rows: Detail[]
  /** WASM の inspect が返した data。 */
  data?: string
}

/** plugin.json の inspect の handles に書いた拡張子の素材の、詳細欄に足す節。 */
export interface InspectModule<T extends PluginTypes = PluginTypes> {
  /** 節の見出し。省略時はプラグインの名前。 */
  label?: string
  /** 節の中身を el 内に描画する。WASM の inspect が none を返した素材では呼ばれない。戻り値の関数は詳細欄を閉じるときに呼ばれる。 */
  mount(el: HTMLElement, api: InspectApi<T>, host: () => Host): void | (() => void)
}

/** mount の戻り値。関数は画面を閉じるときに呼ばれる。false は「扱わない」。 */
export type Mounted = void | (() => void) | false

/** スクリプト（script.ts）の ES モジュールが default エクスポートするオブジェクト。plugin.json の types に書いた機能のものだけを実装すればよい。 */
export interface PluginModule<T extends PluginTypes = PluginTypes> {
  /**
   * format の詳細表示を el 内に描画する。戻り値の関数は画面を閉じるときに呼ばれる。
   * false（または false になる Promise）を返すと、WASM の view が作った画像か、本体が読める形式ならその表示に切り替わる。
   */
  mount?(el: HTMLElement, api: Api<T>, host: () => Host): Mounted | Promise<Mounted>
  /**
   * サムネイルにカーソルを合わせたときのホバー表示を el 内に描画する。戻り値の関数はカーソルが離れたときに呼ばれる。
   * カーソルが乗っている 1 枚に対してのみ呼ばれるため、動画や音声の再生も可能。
   */
  hover?(el: HTMLElement, api: Api<T>, host: () => Host): void | (() => void)
  /**
   * ノートへの埋め込み表示を el 内に描画する。el の幅は本文の幅になり、高さは描画内容に合わせて決まる。
   * 戻り値の関数は埋め込み要素が破棄されるときに呼ばれる。
   */
  embed?(el: HTMLElement, api: Api<T>, host: () => Host): void | (() => void)
  /** link の実装。 */
  links?: LinkModule<T>
  /** 画面 ID → 画面の実装。ID には英数字・ハイフン・アンダースコアのみ使用可能。 */
  screens?: Record<string, ScreenModule<T>>
  /** note の handles に書いた言語名（小文字） → コードブロックの実装。書いていない言語は WASM の code の render が描画する。 */
  code?: Record<string, CodeModule<T>>
  /** カード ID → 概要カードの実装。ID には英数字・ハイフン・アンダースコアのみ使用可能。 */
  covers?: Record<string, CoverModule<T>>
  /** ノートの / メニューに追加する項目。 */
  slash?: SlashItem[]
  /** inspect の節の実装。省略時は WASM の inspect が返した rows を表で表示する。 */
  inspect?: InspectModule<T>
}

/**
 * スクリプトモジュールを定義するヘルパー。`export default definePlugin<{ methods: …; settings: … }>({ mount, screens })` のように記述する。
 * 渡されたオブジェクトをそのまま返し、型推論を補助する。
 */
export const definePlugin = <T extends PluginTypes = PluginTypes>(mod: PluginModule<T>): PluginModule<T> => mod
