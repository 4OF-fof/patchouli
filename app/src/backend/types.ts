import type { Item, Library, Place, Suggestion, Synced, TagCoverPart, Thumbnail } from '../model/library'
import type {
  Fit,
  ItemDetails,
  ItemView,
  Media,
  MenuGroup,
  MenuOutput,
  NotesInfo,
  Part,
  PluginActions,
  PluginReport,
  ScreenInfo,
  UiRef,
} from '../plugins/types'
import type {
  CodeImage,
  Detail,
  FetchInit,
  Fetched,
  Job,
  LinkApi,
  OpFolder,
  OpFolderFile,
  OwnApi,
  PageApi,
} from '../../plugins/sdk'
import type { OpCall } from '../plugins/ops'
import type { SearchFn } from '../model/search'
import type { Page } from '../plugins/links'
import type { UiApi, UiItem } from '../plugins/ui'
import type { Folder } from '../model/folder'
import type { SmartFolder } from '../model/smartFolder'

export interface LibraryState {
  pins: string[]
  smartFolders: SmartFolder[]
}

/** タブごとの、いまの場所までの画面の並び。中身はファイルから読むので、確かめてから使う。 */
export interface SavedTabs {
  tabs: unknown[][]
  /** タブごとの、開いた元の行き先の名前。tabs と同じ順で、ないものは null。 */
  origins?: unknown[]
  current: number
  /** 本体の窓に出していた行き先。ピンは `pin:` に ID を付けたもの。 */
  dest?: string
  /** ワークスペース。tree の葉は panes の index、ペインのタブは tabs の index。 */
  spaces?: unknown[]
  /** サイドバーのピン。並べた順。 */
  pins?: SavedPin[]
}

/** ピン留めしたタブ。中身はファイルから読むので、確かめてから使う。 */
export interface SavedPin {
  id: unknown
  /** 名前を変えたときの名前。 */
  name?: unknown
  /** ペインごとの画面 1 段。左上のペインから順に並べる。 */
  tabs: unknown[]
  /** 分割したものの木。葉は tabs の index。 */
  tree?: unknown
}

export interface ListDiff {
  add?: string[]
  remove?: string[]
}

export interface ItemPatch {
  tags?: ListDiff
  aliases?: ListDiff
  memo?: string
  /** 空にすると削除する。ショートカット（.url）は、リンク先を書き換える */
  url?: string
}

/** 本体が見つからない .meta。 */
export interface Orphan {
  meta: string
  name: string
  /** ある場所。ライブラリからのフォルダの並びを / でつないだもの */
  place: string | null
  kind: 'asset' | 'folderItem' | 'folder' | 'group'
  /** つなぎ直せる先の名前。素材なら同じフォルダのタグもメモもない素材、フォルダなら .meta に ID しかないフォルダ */
  candidates: string[]
}

export interface Opened {
  lib: Library
  location?: string
  /** ライブラリの名前。ないときは場所のフォルダ名を出す */
  libraryName?: string
  smartFolders: SmartFolder[]
  /** 前に開いていたタブとピン。最初の描画の前に並べる。 */
  tabs?: SavedTabs
  orphans?: Orphan[]
  /** プラグインが足す画面。 */
  screens?: ScreenInfo[]
  problems: string[]
}

export interface Changed {
  items: Item[]
  removed: string[]
  folders?: Folder[]
  state?: Partial<LibraryState>
  tagCovers?: Map<string, TagCoverPart[]>
  orphans?: Orphan[]
  problems: string[]
}

export interface Dropped {
  files: number
  folders: {
    key: number
    name: string
    files: number
    subfolders: number
  }[]
  loose: number
}

export type FileDrag =
  | { type: 'enter'; dropped: Dropped }
  | { type: 'over'; x: number; y: number }
  | { type: 'drop'; x: number; y: number; dropped: Dropped }
  | { type: 'leave' }

export interface Imported {
  items: Item[]
  folders: Folder[]
  skipped: number
  failed: string[]
}

/** 右クリックメニューの項目を実行したあと。copy は写すもの、items はプラグインが作ったノートと登録した素材。 */
export interface MenuResult {
  output?: MenuOutput
  copy?: string
  items: Item[]
  /** 書き出した先。 */
  saved?: string
  failed: string[]
}

/** フックが失敗したこと。 */
export interface HookFailed {
  plugin: string
  item: string
  message: string
}

/** job 1 件。label はプラグインの名前。 */
export interface JobStatus extends Job {
  plugin: string
  label: string
}

/** job が失敗したこと。plugin はプラグインの名前。 */
export interface JobFailed {
  plugin: string
  name: string
  message: string
}

/** すべてのプラグインの job。 */
export interface JobActions {
  list(): Promise<JobStatus[]>
  stop(id: number): Promise<void>
  onChange(fn: (jobs: JobStatus[]) => void): () => void
  /** いまの job を 1 回渡し、以降は変わるたびに渡す。 */
  watch(fn: (jobs: JobStatus[]) => void): () => void
  onFailed(fn: (f: JobFailed) => void): () => void
}

/** プラグインのログ 1 行。 */
export interface PluginLog {
  /** UNIX 時間（ミリ秒）。 */
  time: number
  level: 'info' | 'warn'
  text: string
}

/** プラグインごとの直近のログ。開発者モードのとき、プラグインの詳細画面に出す。 */
export interface PluginLogActions {
  list(plugin: string): Promise<PluginLog[]>
  clear(plugin: string): Promise<void>
  /** ログに行が増えるたびに、増えたプラグインの ID を渡す。 */
  onAdded(fn: (plugins: string[]) => void): () => void
}

/** プラグインの details か inspect が詳細欄の行に付けた、絞り込みの値 1 つ。label は行の見出しで、絞り込みの段の名前 */
export interface ItemFilter {
  plugin: string
  label: string
  value: string
}

/** 素材の ID ごとの絞り込みの値 */
export type ItemFilters = Record<string, ItemFilter[]>

/** 素材の詳細欄に足す、プラグインの inspect の節。label はスクリプトの inspect.label か、プラグインの名前。 */
export interface InspectSection {
  plugin: string
  label: string
  rows: Detail[]
  data?: string
  /** スクリプトの inspect.mount で描くとき。 */
  ui?: UiRef
}

export interface KnownLibrary {
  /** まだ開いていないライブラリにはない */
  id?: string
  path: string
  name: string
  opened: number
  exists: boolean
  current: boolean
  /** 秘匿ライブラリ */
  secret: boolean
  /** 秘匿ライブラリで、鍵を開いていない */
  locked: boolean
}

export interface LibraryActions {
  list(): Promise<KnownLibrary[]>
  switch(path: string): Promise<void>
  /** 履歴から消す。秘匿ライブラリなら、この PC に保存した鍵も消す */
  forget(path: string): Promise<void>
  /** 開いているライブラリの名前を変える。変えたあとの名前を返す */
  rename(name: string): Promise<string>
  /** 空のフォルダを選んでもらい、秘匿ライブラリを作って開くライブラリにする。選ばなかったときは false */
  createSecret?: (name: string, password: string, remember: boolean) => Promise<boolean>
  /** 開くライブラリが鍵のない秘匿ライブラリなら、その名前 */
  locked?: () => Promise<string | undefined>
  /** 開くライブラリの鍵を開く。remember なら鍵をこの PC に保存する */
  unlock?: (password: string, remember: boolean) => Promise<void>
}

export type CacheKind = 'library' | 'thumbs' | 'all'

export interface CacheUsage {
  library: number
  thumbs: number
}

export interface UnusedPlugin {
  id: string
  name: string
  version?: string
  bytes: number
}

/** 拡張フォルダの操作。一覧は onChanged で届く。 */
export interface FolderActions {
  /** place の中に作る。名前が重なったら番号を付ける。 */
  create: (type: string, name: string, place: Place) => Promise<OpFolder>
  /** フォルダの素材を空で作り、ID を返す。名前が重なったら番号を付ける。 */
  createItem?: (type: string, name: string, place: Place) => Promise<string>
}

/** フォルダの素材の中。サブフォルダの中を含む。url は中のファイルを画面に出す URL で、stamp（更新日時）が変わると画像を読み直す */
export interface FolderInside {
  files: OpFolderFile[]
  url?: (path: string, stamp: number) => string
}

/** 削除済みの 1 件。key は戻すときと完全に削除するときに使う。place は元のフォルダの場所を「/」でつないだもので、直下なら空。at は削除した日時 */
export interface Trashed {
  key: string
  item: Item
  place: string
  at: Date
}

/** 削除した 1 件の結果。key は戻すときの key、error は削除できなかった理由。 */
export type Deleted = { id: string; key: string } | { id: string; error: string }

/** 削除した項目は、完全に削除するまで削除済みに残る。秘匿ライブラリでは、OS のごみ箱へ移すものを直接消す。 */
export interface TrashActions {
  /** 削除した日時の新しい順。いまの一覧を 1 回渡し、以降は変わるたびに渡す。 */
  watch(fn: (list: Trashed[]) => void): () => void
  /** 元のフォルダに戻す。元のフォルダがなければライブラリの直下に戻す。戻したものは onChanged でも届く。 */
  restore(keys: string[]): Promise<Item[]>
  /** OS のごみ箱へ移す。keys を省くとすべて移す。 */
  purge(keys?: string[]): Promise<void>
}

export interface TidyActions {
  usage(): Promise<CacheUsage>
  clear(kind: CacheKind): Promise<void>
  unusedPlugins(): Promise<UnusedPlugin[]>
  removeUnusedPlugins(): Promise<void>
}

export interface Developer {
  enabled: boolean
  pluginDirs: string[]
  repos: string[]
}

export interface DeveloperActions {
  get(): Promise<Developer>
  set(d: Developer): Promise<void>
  pick(kind: 'dir' | 'repo'): Promise<string | undefined>
}

/** 本体の設定。 */
export interface AppSettings {
  /** ライブラリの外から落としたファイルを、コピーするか移動するか */
  importMode: 'copy' | 'move'
  /** サムネイルの長いほうの辺。standard は 512px、large は 1024px */
  thumbSize: 'standard' | 'large'
  /** 外部ツールの名前 → 指定した場所。書いていないものは PATH から探す */
  commandPaths: Record<string, string>
  /** ノートのリンクの URL を、内蔵ブラウザ（タブ）で開くか、既定のアプリで開くか */
  linkOpen: 'builtin' | 'default'
  /** 波形を作る時間の上限（秒）。0 は上限なし */
  waveLimit: number
  /** ウィンドウを閉じたとき、終了せずにタスクトレイに残る */
  closeToTray: boolean
  /** 音声に設定したサムネイルの画像をジャケットにも適用する */
  thumbAsJacket: boolean
  /** ノートを書き出すとき、リンクしている素材を「名前_assets」に入れる */
  exportNoteAssets: boolean
  /** ノートを書き出すとき、リンクしているノートを「名前_assets」に入れる */
  exportLinkedNotes: boolean
}

export type ThumbApplied = 'thumbnail' | 'jacket'

/** 外から操作してくる口に渡す権限。src-tauri/core/src/ops/list.rs の REMOTE_PERMISSIONS と合わせる。 */
export type RemotePermission =
  | 'read.metadata'
  | 'read.note'
  | 'search.similar'
  | 'create.note'
  | 'write.note'
  | 'write.metadata'
  | 'create.asset'
  | 'delete.item'
  | 'app.window'

/** 外から操作してくる口。key は cli・extension:{ID}・app:{名前}。 */
export interface RemoteClient {
  key: string
  name: string
  allowed: boolean
  permissions: RemotePermission[]
  /** 最後につないできた時刻（ミリ秒） */
  last: number
}

/** 初めてつないできた口が、許可を待っているもの。 */
export interface RemoteAsk {
  id: number
  key: string
  name: string
  permissions: RemotePermission[]
}

export interface SkillPlace {
  dir: string
  installed: boolean
  /** 候補として出す場所か。ほかは選択したフォルダ */
  suggested: boolean
}

export interface RemoteStatus {
  /** アプリと一緒に入れた CLI。見つからなければ undefined */
  cli?: string
  /** PATH に置くコマンド */
  command: string
  /** CLI を PATH に登録したか */
  path: boolean
  /** Native Messaging のホストの名前 */
  host: string
  skills: SkillPlace[]
  /** Native Messaging でつないでよい拡張機能の ID */
  extensions: string[]
  clients: RemoteClient[]
  /** CLI の既定のライブラリの ID */
  library?: string
  /** CLI の既定にできるライブラリ */
  libraries: { id: string; name: string }[]
}

export interface RemoteActions {
  status(): Promise<RemoteStatus>
  setPath(on: boolean): Promise<void>
  /** CLI の既定のライブラリ。undefined なら未設定にする */
  setLibrary(id: string | undefined): Promise<void>
  installSkill(dir: string): Promise<void>
  removeSkill(dir: string): Promise<void>
  pickSkillDir(): Promise<string | undefined>
  addExtension(id: string): Promise<void>
  removeExtension(id: string): Promise<void>
  setClient(key: string, allowed: boolean, permissions: RemotePermission[]): Promise<void>
  forgetClient(key: string): Promise<void>
  /** 許可を待っているもの。 */
  asks(): Promise<RemoteAsk[]>
  /** permissions が undefined なら拒否する。 */
  answer(id: number, permissions: RemotePermission[] | undefined): Promise<void>
  onAsk(cb: (a: RemoteAsk) => void): () => void
  /** 許可を待つのをやめたとき（答えたときと、時間切れのとき）。 */
  onAskClosed(cb: (id: number) => void): () => void
  /** 外から素材かノートを開くよう頼まれたとき。画面ができる前に頼まれたものも、登録したあとに渡す。 */
  onOpen(cb: (id: string) => void): () => void
}

export interface AppSettingsActions {
  get(): Promise<AppSettings>
  /** サムネイルの大きさを変えたときは、サムネイルのキャッシュを消す。 */
  set(s: AppSettings): Promise<void>
  pickCommand(name: string): Promise<string | undefined>
}

/** ログイン時の自動起動。OS の登録を読み書きする。 */
export interface StartupActions {
  /** 自動起動を扱えない OS では undefined。 */
  get(): Promise<boolean | undefined>
  set(on: boolean): Promise<void>
}

/** タグの候補の扱い。auto は選択済みの候補をそのまま付け、confirm は分類の確認に出す。 */
export type TagSuggest = 'auto' | 'confirm' | 'off'

export interface AutoTag {
  enabled: boolean
  installed: boolean
  downloading: boolean
  /** これからダウンロードする大きさ（バイト） */
  need: number
  /** AI が使える GPU。空なら CPU で動かす。インストールする前は undefined */
  gpus?: string[]
  suggest: TagSuggest
  /** AI 検索を使うか */
  search: boolean
}

export interface AutoTagProgress {
  file: string
  done: number
  total: number
}

export interface AutoTagActions {
  get(): Promise<AutoTag>
  /** 有効にするときは、ダウンロードし終えるまで待つ。 */
  set(on: boolean): Promise<void>
  cancelDownload(): Promise<void>
  setSuggest(mode: TagSuggest): Promise<void>
  setSearch(on: boolean): Promise<void>
  onProgress(cb: (p: AutoTagProgress) => void): () => void
}

export interface ContentHit {
  id: string
  score: number
  /** 当たった区間の始まり（秒） */
  at?: number
}

export interface ContentSearch {
  /** AI の子プロセスが起動し終えるまで待つ。 */
  prepare(): Promise<void>
  search(query: string): Promise<ContentHit[]>
  /** 項目に内容が近い項目。score は、ほかの項目すべての点数の平均から標準偏差いくつ分離れているか。AI 検索を使わない設定のときは空 */
  near(id: string): Promise<ContentHit[]>
}

export interface Suggestions {
  /** 選択済みの候補を、確認せずにそのまま付ける */
  apply: boolean
  items: Record<string, Suggestion>
}

export interface TagDecisions {
  /** 分類の確認で承認した item の判断を残す。chosen は付けたタグ、rejected は外した候補。 */
  record(item: string, chosen: string[], rejected: string[]): Promise<void>
  /** item の判断を取り消す。 */
  undo(item: string): Promise<void>
  /** タグを付ける欄に出す候補。 */
  suggestTags: (id: string) => Promise<string[]>
  /** タグのない項目の候補を作り直すたびに呼ぶ。 */
  onSuggestions(cb: (s: Suggestions) => void): () => void
}

export interface PluginWork {
  thumbnails: string[]
  /** 編集のたびに作り直しているサムネイル。thumbnails には入らず、実行中の処理には出さない。 */
  quietThumbnails: string[]
  waveforms: string[]
  /** フックを待っているもの。 */
  hooks: string[]
  /** inspect を待っているもの。 */
  inspections: string[]
  /** ライブラリを確かめ直している。 */
  checking: boolean
}

export interface ArchiveEntry {
  path: string
  size: number
  encrypted: boolean
  /** OS がそのまま実行する形式 */
  executable?: boolean
}

export type ArchiveThumb =
  | {
      path: string
      url: string
      width: number
      height: number
      /** 波形から描いたもの */
      wave?: boolean
      fit?: Fit
      media?: Media
    }
  | { path: string; failed: true }

/** アーカイブの中のファイル。signal を中止すると、動いている処理も中止する。 */
export interface ArchiveActions {
  entries(id: string, signal: AbortSignal): Promise<ArchiveEntry[]>
  /** path を取り出す。返す id で、ライブラリの素材と同じように読み込める。 */
  extract(id: string, path: string, signal: AbortSignal): Promise<{ id: string; url: string }>
  /** 生成できたものから onThumb に渡す。 */
  thumbs(id: string, paths: string[], onThumb: (t: ArchiveThumb) => void, signal: AbortSignal): Promise<void>
  waveform(id: string, path: string): Promise<Uint8Array | null>
  /** 取り出し済みのファイルを文字列として読む。 */
  text(id: string, path: string): Promise<string>
}

/** 書き終えた結果。external は、アプリの外で変わっていたためメモなどを書かずに読み直したときで、item は読み直したもの。 */
export type Saved = { external: true; item: Item } | { external: false }

export interface Backend {
  open(): Promise<Opened>
  saveItem(id: string, patch: ItemPatch): Promise<Saved>
  /** ノートの本文。 */
  noteBody: (id: string) => Promise<string>
  /** 書き換えた本文 body を、最後に読んだ本文 base とファイルの本文に合わせて書く。 */
  syncNote: (id: string, base: string, body: string) => Promise<Synced>
  search: SearchFn
  moveItem(id: string, place: Place): Promise<Item | undefined>
  renameItem(id: string, name: string): Promise<Item | undefined>
  /** 本文を書き換えたノートから離れた。中身が変わったときのフックを呼ぶ。 */
  noteLeft?: (id: string) => Promise<void>
  /** ファイルとメタ情報をまとめて削除済みに移し、ids の順に結果を返す。 */
  deleteItems?: (ids: string[]) => Promise<Deleted[]>
  /** キャンセルしたときは null を返す。 */
  pickThumb?: (id: string) => Promise<ThumbApplied | null>
  pasteThumb?: (id: string) => Promise<ThumbApplied>
  clearThumb?: (id: string) => Promise<void>
  saveState(state: LibraryState): Promise<void>
  /** 最近付けたタグ。新しい順。 */
  tagHistory?: () => Promise<string[]>
  saveTagHistory?: (tags: string[]) => Promise<void>
  /** 最近開いた項目の ID。新しい順。 */
  openHistory?: () => Promise<string[]>
  saveOpenHistory?: (ids: string[]) => Promise<void>
  /** 開いているタブとピンを書き出す。読むのはライブラリを開くとき（Opened の tabs）。 */
  saveTabs?: (tabs: SavedTabs) => Promise<void>
  createNote(name: string, place: Place): Promise<Item>
  /** place の中に印のないフォルダを作る。 */
  createFolder?: (name: string, place: Place) => Promise<Folder>
  /** フォルダの名前を変える。中の項目は、あとで onChanged で届く。 */
  renameFolder?: (id: string, to: string) => Promise<void>
  /** 拡張フォルダの中身をひとつ上のフォルダに移してから、フォルダをごみ箱に移す。印のないフォルダは消せない。中の項目は、あとで onChanged で届く。 */
  deleteFolder?: (id: string) => Promise<void>
  saveTagCover(tag: string, cover: TagCoverPart[]): Promise<void>
  /**
   * 下の階層のタグも合わせて付け替える。素材に付いたタグは saveItem で直す。
   * 変えた先がすでにあれば、keepFrom のときは元の概要を、そうでなければ変えた先の概要を残す。
   */
  renameTag(from: string, to: string, keepFrom: boolean): Promise<void>
  /** タグの概要をごみ箱に移す。 */
  deleteTagCover(tag: string): Promise<void>
  relinkMeta?: (meta: string, to: string) => Promise<void>
  /** .meta をごみ箱に移す。 */
  discardMeta?: (meta: string) => Promise<void>
  chooseLibrary?(): Promise<boolean>
  libraries?: LibraryActions
  tidy?: TidyActions
  trash?: TrashActions
  developer?: DeveloperActions
  appSettings?: AppSettingsActions
  startup?: StartupActions
  remote?: RemoteActions
  autoTag?: AutoTagActions
  contentSearch?: ContentSearch
  tagDecisions?: TagDecisions
  onFileDrag?(cb: (e: FileDrag) => void): () => void
  /** フォルダは、中身ごとフォルダとして取り込む。 */
  importDropped?(place: Place): Promise<Imported>
  importData?: (file: File, place: Place) => Promise<Item>
  onThumbnail(cb: (id: string, thumb: Thumbnail) => void): () => void
  onChanged?(cb: (c: Changed) => void): () => void
  folders?: FolderActions
  folderInside?(id: string): Promise<FolderInside>
  plugins(): Promise<PluginReport>
  pluginActions?: PluginActions
  pluginWork?(): Promise<PluginWork>
  /** いまの PluginWork を 1 回渡し、以降は変わるたびに渡す。 */
  watchWork?(fn: (w: PluginWork) => void): () => void
  stopPluginWork?(part?: 'thumbnail' | 'waveform' | 'hook' | 'inspect'): Promise<void>
  onHookFailed?(fn: (f: HookFailed) => void): () => void
  jobs?: JobActions
  pluginLogs?: PluginLogActions
  /** 開いている項目。裏の処理（サムネイル・AI の区間・フック・details と inspect）でいちばん先にする。 */
  openedItems?(ids: string[]): void
  /** 一覧に見えている項目。裏の処理で、開いている項目の次にする。 */
  seenItems?(ids: string[]): void
  reloadPlugins?(wait: boolean): Promise<Opened>
  /** image の url が blob のときは、使い終わったら呼び出し元で revoke する。 */
  itemView?: (id: string) => Promise<ItemView | null>
  /** ショートカットは前に読んだ行を返し、裏で取り直す。取り直した行は onDetails で届く。 */
  itemDetails?: (id: string) => Promise<ItemDetails>
  onDetails?: (fn: (id: string, rows: ItemDetails['rows']) => void) => () => void
  itemInspections?: (id: string) => Promise<InspectSection[]>
  /**
   * 絞り込みの値。すべての素材の値を full で 1 回渡し、以降は値が変わった素材の値を渡す。
   * 変わった素材の値は変わったあとのすべての値で、値がなくなった素材は空の配列。
   */
  watchFilters?(fn: (values: ItemFilters, full: boolean) => void): () => void
  revealItem?: (id: string) => Promise<void>
  /** 秘匿ライブラリを開いているとき。既定のアプリで開く操作を無効にして表示する */
  sealed?: boolean
  openItemDefault?: (id: string) => Promise<void>
  /** 保存先を選んでもらってファイルに書き出し、書き出した場所を返す。選ぶのをやめたら undefined。 */
  exportFile?: (name: string, data: string) => Promise<string | undefined>
  /** 保存先を選んでもらって項目を書き出し、書き出した場所を返す。2 件以上は ZIP にまとめる。選ぶのをやめたら undefined。 */
  exportItems?: (ids: string[]) => Promise<string | undefined>
  itemPath?: (id: string) => Promise<string>
  /** プラグインが右クリックメニューに足す項目。ids は選んでいるものすべて。項目のないプラグインは含めない。 */
  itemMenu?: (ids: string[]) => Promise<MenuGroup[]>
  /** プラグインの項目を選んだとき。 */
  runItemMenu?: (ids: string[], plugin: string, entry: string) => Promise<MenuResult>
  waveform?: (id: string) => Promise<Uint8Array | null>
  uiApi?: (item: UiItem, plugin: string) => UiApi
  /** プラグインの、ライブラリの操作と、自分の設定と残した値の窓口。 */
  ownApi?: (plugin: string) => OwnApi
  /** プラグインの page の WASM の窓口。openScreen・inspection・toast は画面の側で足す。 */
  pageApi?: (plugin: string) => Pick<PageApi, 'call' | 'jobs' | 'models'>
  /** コアの操作の一覧（src-tauri/core/src/ops/list.rs）にある操作を、スクリプトとして呼ぶ。 */
  op?: OpCall
  /** ノートに足すもの（コードブロックを描くものと / の項目）。プラグインを読み直すと変わる。 */
  notes?: () => NotesInfo
  /** plugin の WASM でコードブロックを描く。 */
  renderCode?: (plugin: string, lang: string, source: string) => Promise<CodeImage>
  /** plugin の fetch に書いたホストへ取りに行く。 */
  pluginFetch?: (plugin: string, url: string, init?: FetchInit) => Promise<Fetched>
  uiUrl?: (ui: UiRef) => string
  /** url の part を受け持つもの。 */
  linkOf?: (url: string, part: Part) => LinkShown
  /** url を受け持つプラグインの ID。 */
  linkPlugin?: (url: string) => string | undefined
  /** URL の素材と同じ作り方のサムネイル（blob の URL）。作れなければ undefined。使い終わったら呼び出し元で revoke する。 */
  linkThumb?: (url: string) => Promise<string | undefined>
  /** URL を既定のアプリで開く。 */
  openUrl?: (url: string) => Promise<void>
  /** タブの中に出す外のページ。ないときは iframe で出す。 */
  browser?: BrowserActions
  archive?: ArchiveActions
}

/** URL の表示。ui があれば links のプラグインが描き、なければ本体が page（OGP）から作る。 */
export interface LinkShown {
  url: string
  ui?: { url: string; api: LinkApi }
  page: () => Promise<Page>
}

/** 外のページの位置と大きさ（CSS の px）。 */
export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface BrowserActions {
  /** key の外のページを bounds に出す。url が前と違えば開き直す。 */
  show(key: string, url: string, bounds: Bounds): Promise<void>
  go(key: string, to: 'back' | 'forward' | 'reload'): Promise<void>
  hide(key: string): Promise<void>
  close(key: string): Promise<void>
  /** 本体の画面のうち、外のページを見せる穴と、その上に重ねる表示を、描く順に伝える。 */
  layer(layers: PageLayer[]): Promise<void>
  /** 本体の窓の中のカーソルの位置（本体の画面の座標）。窓の外か、ほかの窓に隠れた所なら null。 */
  pointer(): Promise<{ x: number; y: number } | null>
  /** key の外のページの上に color の面を重ねて暗くする。null なら外す。ページを開き直すと消える。 */
  shade(key: string, color: string | null): Promise<void>
  /** 外のページの中が押されてフォーカスが移ったら知らせる。戻り値で知らせをやめる。 */
  onFocus(fn: (key: string) => void): () => void
  /** 外のページの中で別のページを開いたら、その URL と戻れるか・進めるかを知らせる。戻り値で知らせをやめる。 */
  onMoved(fn: (key: string, at: PageAt) => void): () => void
  /** 外のページが新しいウィンドウで URL を開こうとしたら知らせる。ウィンドウは開かない。戻り値で知らせをやめる。 */
  onPopup(fn: (key: string, url: string) => void): () => void
  /** 外のページの中で音が鳴りはじめたか止んだら知らせる（Windows のみ）。戻り値で知らせをやめる。 */
  onAudio(fn: (key: string, playing: boolean) => void): () => void
}

export interface PageLayer extends Bounds {
  /** 外のページを見せる穴か、穴の上に重ねる表示か */
  hole: boolean
  radius: number
}

export interface PageAt {
  url: string
  back: boolean
  forward: boolean
}
