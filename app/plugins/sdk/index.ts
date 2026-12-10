/*
 * プラグイン作成用の型定義とヘルパー。plugin.json の型とスクリプトに渡される API を定義する。
 * 元ファイルは app/plugins/sdk/ にあり、テンプレートとプラグインの patchouli/ は scripts/plugin-sdk.ts でコピーされる。
 * プラグインは patchouli/ を @patchouli/plugin パッケージとして依存し、スクリプトから `@patchouli/plugin` として import する（ビルド時は cli.ts が解決する）。
 * solid-js・@solidjs/web など shared.ts に挙げたモジュールはビルド時にアプリ本体の読み込んだものへの参照に書き換わる。
 *
 * スクリプトはアプリ本体と同じドキュメント上で描画されるため、Token に挙げた本体の CSS 変数を使用できる。ほかの変数は予告なく変わる。
 * button・input・select・textarea は周りの文字の書体と色を引き継ぐ。アプリ本体と同じ見た目の欄やボタンは `@patchouli/ui` の部品を使う。
 * mount・embed・screens・code・inspect の描画領域内では次のものが働く。
 * - select をクリックするとアプリ本体のカスタムドロップダウンが開き、選択時は標準の select と同様に value の更新と input・change イベントの発火が行われる
 * - data-tip 属性を付けた要素にはアプリ本体のツールチップが表示される
 * 独自のスタイルは .module.css に書いて import する。build がクラス名をほかのプラグインや本体と重ならない名前にして script.js に入れ、
 * アプリ本体がスクリプトを読み込むときに画面に入れる。.module.css の型の宣言は css.d.ts にあり、tsconfig の include に足して使う。
 *
 * 描画する関数（mount・thumb・hover・embed・render）は、アプリ本体が描画領域を置いた所の文脈の中で呼ぶ。関数の中で render を呼ぶと、
 * `@patchouli/ui` の部品は描画領域のある窓に出て、useHost はその窓を、useShown は描画領域が見えているかを返す。
 * await のあとで render を呼ぶときは、関数の先頭で getOwner() を取っておき、runWithOwner に渡して呼ぶ。
 */

import type { IconName } from '@patchouli/ui'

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
  | '--stage'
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
  | '--folder'
  | '--warn'
  | '--danger'
  | '--danger-soft'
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
  /** 拡張子（小文字）。フォルダの素材は種類（<プラグイン ID>/<名前>）。 */
  ext: string
  /** 実ファイルの URL。fetch や img・video の src にそのまま使用できる（環境やフォルダの素材では未定義）。 */
  url?: string
  /** サムネイルの URL（未生成の場合は undefined）。 */
  thumb?: string
}

/**
 * プラグインごとの型定義。definePlugin に型引数として渡すと call・jobs と settings に型が付く。
 * - methods: WASM の call で呼び出せる関数（名前 → 関数型、引数は 0 個または 1 個）。引数と戻り値は JSON として受け渡される。どのスクリプトからも呼び出せる
 * - jobs: WASM の job の名前 → 関数型（引数は 0 個または 1 個）。引数は JSON として渡される
 * - settings: 設定のキー → 値の型。plugin.json の settings の key と合わせる
 */
export interface PluginTypes {
  methods?: object
  jobs?: object
  settings?: object
}

/** 型指定なしの call。 */
export type AnyMethods = Record<string, (args?: unknown) => unknown>

type MethodsOf<T> = T extends { methods: infer M extends object } ? M : AnyMethods
type JobsOf<T> = T extends { jobs: infer M extends object } ? M : AnyMethods
type SettingsOf<T> = T extends { settings: infer S extends object } ? S : Record<string, SettingValue>
type ArgsOf<F> = F extends (...args: infer A) => unknown ? A : never
type ResultOf<F> = F extends (...args: never[]) => infer R ? Awaited<R> : never
/** 引数の後ろに CallOptions を足したもの。引数のない関数でも、opts を渡すときは args に undefined を置く。 */
type CallArgsOf<F> = F extends (...args: infer A) => unknown
  ? A extends [unknown]
    ? [args: A[0], opts?: CallOptions]
    : [args?: A[0], opts?: CallOptions]
  : never

/** 素材の詳細表示のスクリプトから WASM の call を呼び出すインターフェース。 */
export interface Caller<M extends object = AnyMethods> {
  /**
   * WASM の call を呼び出す。開いている素材を targets に渡す。引数は JSON に変換して渡し、戻り値の JSON をパースして返す（空文字列なら undefined）。
   * WASM が作った素材とノートは、開いている素材と同じ場所に置く。
   */
  call<K extends keyof M & string>(method: K, ...args: ArgsOf<M[K]>): Promise<ResultOf<M[K]>>
}

/** 画面と詳細欄の節のスクリプトから WASM の call を呼び出すときの指定。 */
export interface CallOptions {
  /** WASM の targets に渡す項目の ID。省略時は渡さない。 */
  items?: string[]
  /** WASM が作った素材とノートを置く場所。省略時は items の先頭と同じ場所（items がなければライブラリの直下）。 */
  place?: OpPlace
}

/** どのスクリプトの API にもある部分。ライブラリの操作（Ops）と、プラグインの設定・保存データ、描いた画面の音と見えているか。 */
export interface OwnApi<T extends PluginTypes = PluginTypes> extends Ops {
  /** 現在の設定値を取得する。secret の値も含む。 */
  settings(): Promise<SettingsOf<T>>
  /** 現在の設定値を渡し、以降は変わるたびに渡す。本体の設定画面や setSetting で変えたときも届く。戻り値の関数で解除する。画面を閉じると解除される。 */
  watchSettings(fn: (settings: SettingsOf<T>) => void): () => void
  setSetting<K extends keyof SettingsOf<T> & string>(key: K, value: SettingsOf<T>[K]): Promise<void>
  /** ライブラリごとに保存されたプラグイン固有データを取得する（WASM の get-data と共通）。未保存の場合は undefined。 */
  getData(key: string): Promise<string | undefined>
  /**
   * key のデータを渡し、以降は変わるたびに渡す。ほかの画面や WASM の set-data で書き換えたときも届く。未保存か削除されたときは undefined。
   * 戻り値の関数で解除する。画面を閉じると解除される。
   */
  watchData(key: string, fn: (value: string | undefined) => void): () => void
  /** データを保存する。value を省略すると削除される。 */
  setData(key: string, value?: string): Promise<void>
  /**
   * 描いた画面で音が鳴っているかを知らせる。鳴っているあいだ、画面を置いたタブのアイコンがスピーカーになる。
   * 画面の中の video・audio の要素は本体が見るので、知らせるのは iframe の中など本体から見えないものだけでよい。画面を閉じると止んだとみなす。
   */
  setPlaying(playing: boolean): void
  /**
   * 描いた画面を置いたタブが見えているか。裏のタブで開いた画面では false になる。分割したときは、操作していないペインも見えている。
   * 隠れているあいだは画面の大きさが 0 になるので、大きさで決めるものは見えてから作る。Solid の計算の中で読むと、変わったときに計算し直す。
   */
  shown(): boolean
  /** shown が変わったときに呼ばれるリスナーを登録する。戻り値の関数で解除する。画面を閉じると解除される。 */
  onShownChange(fn: (shown: boolean) => void): () => void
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
  /** フォルダの素材の詳細表示（mount）でだけある。 */
  page?: FolderItemPage<T>
}

/** フォルダの素材の詳細表示に渡す、WASM の呼び出しとライブラリの読み取り。 */
export interface FolderItemPage<T extends PluginTypes = PluginTypes> extends PageApi<T> {
  /** 現在のライブラリ内の全項目。Solid の計算の中で読むと、項目の追加・変更・削除を追える。項目は凍結してあり、中身が変わっていなければ前と同じオブジェクトを返す。 */
  libraryItems(): LibraryItem[]
  /** Solid の計算の中で読むと、その項目の変化を追える。返す項目は libraryItems と同じ。 */
  findItem(id: string): LibraryItem | undefined
  /** 項目の追加・変更・削除時に呼ばれるリスナーを登録する。戻り値の関数で解除する。画面を閉じると解除される。 */
  onItemsChange(fn: () => void): () => void
  /** 詳細表示の上の帯に置く要素の入れ物。帯のない所では表示されない。 */
  band: Band
  /** 詳細表示の右の列を使うペインの置き場。右の列のない所では表示されない。 */
  side: Side
}

/** 上の帯に置く要素の入れ物。meta は名前の横、tools は右端。 */
export interface Band {
  meta: HTMLElement
  tools: HTMLElement
}

/**
 * 右の列を使うペインの置き場。ペインを足すと、上の帯の情報のボタンの隣にペインのボタンが並び、押すと右の列にペインを出す。
 * 右の列は情報とほかのペインで場所を分け合い、どれか 1 つを出す。出しているもののボタンをもう一度押すと列を閉じる。
 */
export interface Side {
  /** ペインを足す。ボタンは足した順に並ぶ。 */
  add(options: PaneOptions): Pane
}

export interface PaneOptions {
  /** 帯のボタンのアイコン。 */
  icon: IconKey
  /** 帯のボタンの名前。ツールチップにも出す。 */
  label: string
}

/** 右の列に出すペイン。 */
export interface Pane {
  /** 中身を描く入れ物。縦に並べる枠で、高さは列に合わせる。ほかのものを出したり列を閉じたりしても中身は残る。 */
  body: HTMLElement
  /** 右の列にこのペインを出す。列を閉じていれば開く。 */
  show(): void
  /** 右の列で出すものをこのペインにする。列は開け閉めしない。 */
  select(): void
  /** ペインとボタンを外す。このペインを出していれば、右の列には情報を出す。 */
  remove(): void
}

/** ファイルの詳細欄に追加する 1 行。 */
export interface Detail {
  label: string
  value: string
  /** WASM の details と inspect が行に付けた、素材の一覧の絞り込みに使う値。label が段の名前。 */
  filter?: string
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
 * 通信先は plugin.json の fetch に指定したホスト名に制限される（最大 16 MB）。
 */
export interface LinkApi<T extends PluginTypes = PluginTypes> extends OwnApi<T> {
  url: string
  fetch(url: string, init?: FetchInit): Promise<Fetched>
}

/** plugin.json の item の links に書いたホスト名の URL を描画する実装。サムネイル・詳細欄・区間データは WASM の link-thumbnail・link-details・link-excerpt が作る。 */
export interface LinkModule<T extends PluginTypes = PluginTypes> {
  /** 詳細表示を描画する。戻り値の関数は画面を閉じるときに呼ばれる。 */
  mount?(el: HTMLElement, api: LinkApi<T>): void | (() => void)
  /** ショートカットのサムネイルにカーソルを合わせたときのホバー表示を描画する。戻り値の関数はカーソルが離れたときに呼ばれる。 */
  hover?(el: HTMLElement, api: LinkApi<T>): void | (() => void)
  /** ノートへの埋め込み表示を描画する。ショートカットの埋め込みと URL の直接埋め込みの両方で使われる。 */
  embed?(el: HTMLElement, api: LinkApi<T>): void | (() => void)
}

/** WASM の code の render が返す描画結果。svg は SVG 文字列、png は PNG バイト列。 */
export type CodeImage = { svg: string } | { png: Uint8Array<ArrayBuffer> }

/**
 * ノートのコードブロック 1 件に対する API。fetch は LinkApi と同様に plugin.json の fetch に指定したホストへのみ通信可能。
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
  render(el: HTMLElement, api: CodeApi<T>): void | (() => void)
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
  /** 拡張子（小文字）。フォルダの素材は種類（<プラグイン ID>/<名前>）。 */
  ext: string
  /** 入っているいちばん内側のフォルダ。id は openFolder や items.list の folder と同じもの。ライブラリの直下なら null。 */
  folder: OpRef | null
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
  /** 開いた画面の entry().items に渡す項目の ID。 */
  items?: string[]
  /** 開いた画面の entry().state に渡す値。開いているタブと一緒に保存され、アプリを開き直しても渡される。 */
  state?: Json
}

/** フォルダのページを開く際のオプション。 */
export interface FolderOptions extends OpenOptions {
  /** 開いた拡張フォルダの画面の entry().state に渡す値。開いているタブと一緒に保存され、アプリを開き直しても渡される。 */
  state?: Json
}

/**
 * 画面を開いた経路と、渡された値。
 * - app: サイドバー・コマンド・起動時に開く画面から
 * - menu: 項目の右クリックメニュー（WASM の run-menu が返した screen）か、フォルダの右クリックメニュー（screens の folderMenu）から
 * - screen: openScreen から
 * - folder: 拡張フォルダを開いたとき（screens の folder）
 */
export interface Entry {
  from: 'app' | 'menu' | 'screen' | 'folder'
  /** 右クリックメニューで選んでいた項目か、openScreen の items で渡された項目。ないときは空配列。 */
  items: LibraryItem[]
  /** 右クリックメニューを開いたフォルダか、開いた拡張フォルダ。名前を変えると新しい名前になる。 */
  folder?: OpFolder
  /** openScreen か openFolder の state で渡された値。 */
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
  /** WASM の task の progress で渡した data。最後に渡したものを、動いているあいだだけ持つ。 */
  data?: Json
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
  /** 列の中で動かす順。高いものから、同じなら入れた順に動く。既定は normal。 */
  priority?: 'high' | 'normal' | 'low'
}

/** WASM の job を動かす API。job はプラグインの列ごとに 1 つずつ順に動く。 */
export interface Jobs<J extends object = AnyMethods> {
  /** job を列の待ち行列に入れ、ID を返す。args は JSON に変換して渡す。job で作ったものは place に置く（省略時はライブラリの直下）。 */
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
  /** job の状態が変わったときに呼ばれるリスナーを登録する。戻り値の関数で解除する。画面を閉じると解除される。 */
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
 * WASM は models の path で場所を、open で読むためのファイルを受け取る。
 */
export interface Models {
  state(): Promise<ModelsState>
  /** ないものをダウンロードする。終わると解決し、失敗したときと cancel で止めたときは reject する。途中で止めたものは次は続きから読む。 */
  download(): Promise<void>
  cancel(): Promise<void>
  /** 状態が変わったときに呼ばれるリスナーを登録する。ダウンロード中は進み具合が変わるたびに呼ぶ。戻り値の関数で解除する。画面を閉じると解除される。 */
  onChange(fn: (state: ModelsState) => void): () => void
}

/** プラグインの WASM を呼び出す API。call と jobs には plugin.wasm の call・job の export が必要。 */
export interface PageApi<T extends PluginTypes = PluginTypes> {
  /** WASM の call を呼び出す。opts.items の項目を targets に渡す。引数は JSON に変換して渡し、戻り値の JSON をパースして返す（空文字列なら undefined）。 */
  call<K extends keyof MethodsOf<T> & string>(
    method: K,
    ...args: CallArgsOf<MethodsOf<T>[K]>
  ): Promise<ResultOf<MethodsOf<T>[K]>>
  jobs: Jobs<JobsOf<T>>
  models: Models
  /** このプラグインの画面を開く。 */
  openScreen(id: string, opts?: ScreenOptions): void
  /** フォルダの ID（folders.list の id や items.list の folder の id）で、フォルダのページを開く。 */
  openFolder(id: string, opts?: FolderOptions): void
  /** 素材かノートを開く。 */
  open(id: string, opts?: OpenOptions): void
  openTag(tag: string, opts?: OpenOptions): void
  /** 本体でこのプラグインのページを開く。設定を編集できる。 */
  openSettings(opts?: OpenOptions): void
  /** このプラグインの WASM の inspect が項目 id について返したもの。返していなければ undefined。plugin.json の item の inspect が必要。 */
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
  /** 画面を開いた経路と、渡された値。 */
  entry(): Entry
  /**
   * フォルダの一覧が変わったとき（作成・名前の変更・削除）に呼ばれるリスナーを登録する。種類は問わない。folders.list で読み直す。
   * 戻り値の関数で解除する。画面を閉じると解除される。
   */
  onFoldersChange(fn: () => void): () => void
  /** 現在のライブラリ内の全項目。Solid の計算の中で読むと、項目の追加・変更・削除を追える。項目は凍結してあり、中身が変わっていなければ前と同じオブジェクトを返す。 */
  libraryItems(): LibraryItem[]
  /** Solid の計算の中で読むと、その項目の変化を追える。返す項目は libraryItems と同じ。 */
  findItem(id: string): LibraryItem | undefined
  /** 項目の追加・変更・削除時に呼ばれるリスナーを登録する。戻り値の関数で解除する。画面を閉じると解除される。 */
  onItemsChange(fn: () => void): () => void
  /** 画面の上の帯に置く要素の入れ物。帯のない所では表示されない。 */
  band: Band
  /** 本体が描く素材の一覧。 */
  list: ItemList
}

/**
 * 本体が描く素材の一覧。絞り込み・並べ替え・選択・右クリック・ドラッグ・のぞき見は本体の一覧と同じに動く。
 * show を呼ぶと、画面の上の帯に一覧の表示・並べ替え・絞り込みの操作が出る。
 */
export interface ItemList {
  /** 一覧の要素。画面の好きな場所に置く。中でスクロールするので、高さは置いた先で決める。 */
  el: HTMLElement
  /** 出すものを決める。呼ぶまでは何も描かない。 */
  show(p: ItemListShow): void
}

export interface ItemListShow {
  /** 出すフォルダの ID。省略するとライブラリ全体。フォルダを指定すると、中のフォルダのカードも並べる。 */
  folder?: string
  /** 中のフォルダの項目も出す。 */
  deep?: boolean
  /** すべてを持つ項目だけを出す。 */
  tags?: string[]
  /** どれかの拡張子（フォルダの素材は種類）の項目だけを出す。 */
  exts?: string[]
}

/**
 * アプリ本体に追加するカスタム画面 1 つ。「すべて」「フォルダ」「タグ一覧」と並ぶアプリとしてサイドバーの上段に置き、コマンドからも開ける。
 * folder を書いた画面は拡張フォルダの画面になり、その種類のフォルダを開いたときに出す。
 */
export interface ScreenModule<T extends PluginTypes = PluginTypes> {
  /** アプリのツールチップやタブに表示する名前。 */
  label: string
  /**
   * 拡張フォルダの種類の名前（plugin.json の folder の handles）。書くと、その種類のフォルダを開いたときにこの画面を出し、api.entry().folder で開いたフォルダを渡す。
   * app・tab・folderMenu は無視し、openScreen でも開けない。
   */
  folder?: string
  /** アプリ（サイドバー）・タブ・コマンドに表示するアイコン。省略時はプラグイン自体のアイコン（plugin.json の icon）になる。 */
  icon?: IconKey
  /** アプリ（サイドバー上段のアイコン）・コマンド・起動時に開くアプリの選択肢に表示するか（省略時は true）。false の画面は右クリックメニューなどから開く。 */
  app?: boolean
  /** タブで開けるか（省略時は true）。false の画面はタブの列に入れず、アプリと同じく画面を 1 つだけ持つ。開くたびに作り直し、新しいタブや重ねて表示で開く指定は無視する。 */
  tab?: boolean
  /** フォルダの右クリックメニューに出す項目名。どのフォルダにも出し、選ぶとこの画面を開いて api.entry().folder でそのフォルダを受け取る。 */
  folderMenu?: string
  /** el 内に画面を描画する。el は画面全体の領域を持ち、溢れた内容はスクロール可能になる。戻り値の関数は画面を閉じるときに呼ばれる。 */
  mount(el: HTMLElement, api: ScreenApi<T>): void | (() => void)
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

/** 素材の詳細欄の節に対する API。 */
export interface InspectApi<T extends PluginTypes = PluginTypes> extends OwnApi<T>, PageApi<T> {
  /** 詳細欄を開いている素材。 */
  target: Item
  /** WASM の inspect が返した rows。 */
  rows: Detail[]
  /** WASM の inspect が返した data。 */
  data?: string
}

/** plugin.json の item の inspect に書いた拡張子の素材の、詳細欄に足す節。 */
export interface InspectModule<T extends PluginTypes = PluginTypes> {
  /** 節の見出し。省略時はプラグインの名前。 */
  label?: string
  /** 節の中身を el 内に描画する。WASM の applies が false を返した素材と、inspect が none を返した素材では呼ばれない。戻り値の関数は詳細欄を閉じるときに呼ばれる。 */
  mount(el: HTMLElement, api: InspectApi<T>): void | (() => void)
}

/** mount の戻り値。関数は画面を閉じるときに呼ばれる。false は「扱わない」。 */
export type Mounted = void | (() => void) | false

/** スクリプト（script.ts）の ES モジュールが default エクスポートするオブジェクト。plugin.json の types に書いた機能のものだけを実装すればよい。 */
export interface PluginModule<T extends PluginTypes = PluginTypes> {
  /**
   * plugin.json の item の files と kinds の素材の詳細表示を el 内に描画する。戻り値の関数は画面を閉じるときに呼ばれる。
   * false（または false になる Promise）を返すと、WASM の view が作った画像か、本体が読める形式ならその表示に切り替わる。
   */
  mount?(el: HTMLElement, api: Api<T>): Mounted | Promise<Mounted>
  /**
   * 一覧のカードのサムネイルを el 内に描画する。item の files と kinds の素材で使い、WASM の thumbnail の画像より優先する。フォルダの素材のカードでは、枠の中（表紙・名前・種類など）をすべて描く。
   * el はカードの大きさを持ち、枠はアプリ本体が描く。カードはボタンなので、操作できる要素は置かない。戻り値の関数は、カードが破棄されるときと、素材の名前や中身が変わって描き直す前に呼ばれる。
   * false（または false になる Promise）を返すと、WASM の thumbnail の画像に切り替わる。フォルダの素材では、その画像を表紙にしてアプリ本体が名前と種類を添える。
   */
  thumb?(el: HTMLElement, api: Api<T>): Mounted | Promise<Mounted>
  /**
   * サムネイルにカーソルを合わせたときのホバー表示を el 内に描画する。戻り値の関数はカーソルが離れたときに呼ばれる。
   * カーソルが乗っている 1 枚に対してのみ呼ばれるため、動画や音声の再生も可能。
   */
  hover?(el: HTMLElement, api: Api<T>): void | (() => void)
  /**
   * ノートへの埋め込み表示を el 内に描画する。el の幅は本文の幅になり、高さは描画内容に合わせて決まる。
   * 戻り値の関数は埋め込み要素が破棄されるときに呼ばれる。
   */
  embed?(el: HTMLElement, api: Api<T>): void | (() => void)
  /** item の links の実装。 */
  links?: LinkModule<T>
  /** 画面 ID → 画面の実装。ID には英数字・ハイフン・アンダースコアのみ使用可能。 */
  screens?: Record<string, ScreenModule<T>>
  /** note の handles に書いた言語名（小文字） → コードブロックの実装。書いていない言語は WASM の code の render が描画する。 */
  code?: Record<string, CodeModule<T>>
  /** ノートの / メニューに追加する項目。 */
  slash?: SlashItem[]
  /** item の inspect の節の実装。省略時は WASM の inspect が返した rows を表で表示する。 */
  inspect?: InspectModule<T>
  /** 種類の名前（plugin.json の item の kinds と folder の handles） → 表示名とアイコン。書いた順に作成メニューとフォルダの画面に並ぶ。省略時は種類の名前を出す。 */
  kinds?: Record<string, KindInfo>
}

/** フォルダの素材と拡張フォルダの種類の表示。 */
export interface KindInfo {
  label: string
  /** 省略時はプラグイン自体のアイコン（plugin.json の icon）になる。 */
  icon?: IconKey
}

/**
 * スクリプトモジュールを定義するヘルパー。`export default definePlugin<{ methods: …; settings: … }>({ mount, screens })` のように記述する。
 * 渡されたオブジェクトをそのまま返し、型推論を補助する。
 */
export const definePlugin = <T extends PluginTypes = PluginTypes>(mod: PluginModule<T>): PluginModule<T> => mod
