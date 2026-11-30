/*
 * ライブラリを操作する口。名前と引数は CLI の JSON-RPC（app/src-tauri/core/src/ops/list.rs）と同じ。
 * スクリプトはアプリ本体と同じ権限で動くため、すべての操作を使用できる。
 * 書き換えた結果は、操作が終わったあとに画面の API の items と onChange に反映される。
 */

/** 所属するプロジェクトかグループ。 */
export interface OpRef {
  id: string
  name: string
}

/** 操作が返す項目。 */
export interface OpItem {
  id: string
  name: string
  /** 拡張子（小文字）。 */
  ext: string
  type: 'note' | 'asset'
  project: OpRef | null
  group: OpRef | null
  tags: string[]
  aliases: string[]
  memo: string
  url: string | null
  /** ファイルのパス。 */
  file: string
  /** 更新日時（ミリ秒）。 */
  mtime: number
  width?: number
  height?: number
}

/** 置き場所。group を指定すると、そのグループのプロジェクトになる。 */
export interface OpPlace {
  /** プロジェクトの ID。 */
  project?: string
  /** グループの ID。 */
  group?: string
}

/** 作るときに付けるもの。 */
export interface OpAdding extends OpPlace {
  tags?: string[]
}

export interface OpProject {
  /** 名前を変えても変わらない ID。 */
  id: string
  name: string
  /** 中のファイルを素材として扱う拡張フォルダなら、その種類（<プラグイン ID>/<名前>）。ID は拡張フォルダと同じ。 */
  type: string | null
  /** 中の素材とノートの数（グループの中を含む）。 */
  count: number
}

export interface OpGroup {
  id: string
  name: string
  project: OpRef | null
  /** 親のグループ。 */
  parent: OpRef | null
}

/** 拡張フォルダ。 */
export interface OpFolder {
  id: string
  name: string
  /** 種類（<プラグイン ID>/<名前>）。 */
  type: string
  /** 更新日時（ミリ秒）。中のファイルの更新も含む。 */
  mtime: number
  /** 中のファイルを素材として扱う。作ったときの plugin.json の folder の assets で決まる。中は items.* で読み書きする。 */
  assets: boolean
  /** コレクションのページのカードの表紙。folders.setCover で書いたもの。 */
  cover: { image?: string; text?: string }
}

/** 拡張フォルダの中のファイル。 */
export interface OpFolderFile {
  /** フォルダからのパス。/ で区切る。 */
  path: string
  /** 大きさ（バイト）。 */
  size: number
  /** 更新日時（ミリ秒）。 */
  mtime: number
}

export interface Ops {
  library: {
    /** 開いているライブラリの場所と件数。 */
    info(): Promise<{
      root: string
      name: string | null
      assets: number
      notes: number
      projects: number
      groups: number
      tags: number
    }>
  }
  items: {
    /** 更新順の一覧。query は名前・別名・メモ・ノートの本文で探す語（空白区切りで、すべてを含む項目）。limit の既定は 50。 */
    list(p?: {
      query?: string
      /** サブタグも含む。複数指定すると、すべてが付いている項目。 */
      tags?: string[]
      /** プロジェクトの ID。空文字列なら、所属なしの項目。 */
      project?: string
      /** サブグループの項目は含まない。 */
      group?: string
      type?: 'note' | 'asset'
      exts?: string[]
      limit?: number
      offset?: number
    }): Promise<{ total: number; items: OpItem[] }>
    get(p: { id: string }): Promise<OpItem>
    /** ファイルかフォルダを取り込む。フォルダはグループになる。move を省略すると設定の取り込み方に従う。 */
    import(p: OpAdding & { paths: string[]; url?: string; move?: boolean }): Promise<{
      items: OpItem[]
      groups: { id: string; name: string }[]
      skipped: number
      failed: string[]
    }>
    /** URL のファイルをダウンロードして取り込む。cookie はダウンロード元と同じホストにだけ送る。 */
    importUrl(p: OpAdding & { url: string; name?: string; referer?: string; cookie?: string }): Promise<OpItem>
    /** ページの URL をショートカットとして追加する。name を省略するとページのタイトルになる。 */
    addLink(p: OpAdding & { url: string; name?: string }): Promise<OpItem>
    /** data は Base64。name は拡張子つきのファイル名。 */
    importData(p: OpAdding & { name: string; data: string; url?: string }): Promise<OpItem>
    /** 素材のファイルの中身を置き換える。data は Base64。 */
    replace(p: { id: string; data: string }): Promise<OpItem>
    /** memo と url は空文字列で削除する。 */
    update(p: {
      id: string
      addTags?: string[]
      removeTags?: string[]
      addAliases?: string[]
      removeAliases?: string[]
      memo?: string
      url?: string
    }): Promise<OpItem>
    setTags(p: { id: string; tags: string[] }): Promise<OpItem>
    rename(p: { id: string; name: string }): Promise<OpItem>
    move(p: OpPlace & { id: string }): Promise<OpItem>
    /** ごみ箱に移す。 */
    delete(p: { id: string }): Promise<null>
  }
  notes: {
    /** 本文（Markdown）。 */
    read(p: { id: string }): Promise<string>
    /** 同名のノートがあれば、名前の末尾に番号が付く。 */
    create(p: OpAdding & { name: string; body?: string; url?: string }): Promise<OpItem>
    write(p: { id: string; body: string }): Promise<OpItem>
    /** 本文の末尾に追記する。 */
    append(p: { id: string; text: string }): Promise<OpItem>
  }
  tags: {
    list(): Promise<{ tag: string; count: number }[]>
    /** サブタグと、項目に付いているタグも変える。items は変えた項目の数。 */
    rename(p: { from: string; to: string }): Promise<{ items: number }>
  }
  projects: {
    list(): Promise<{ projects: OpProject[]; groups: OpGroup[] }>
    create(p: { name: string }): Promise<{ id: string; name: string }>
    rename(p: { id: string; name: string }): Promise<null>
    delete(p: { id: string }): Promise<null>
  }
  groups: {
    create(p: OpPlace & { name: string }): Promise<OpGroup>
  }
  /** 拡張フォルダ。WASM からは、plugin.json の folder に書いた自分の種類のものだけを扱える。 */
  folders: {
    /** type を省略すると、すべての種類。 */
    list(p?: { type?: string }): Promise<{ folders: OpFolder[] }>
    /** ライブラリの直下に作る。名前が重なったら番号を付ける。 */
    create(p: { type: string; name: string }): Promise<{ id: string; name: string; assets: boolean }>
    rename(p: { id: string; name: string }): Promise<{ name: string }>
    /** フォルダと .meta をごみ箱に移す。 */
    delete(p: { id: string }): Promise<null>
    /** サブフォルダの中を含む。 */
    files(p: { id: string }): Promise<{ files: OpFolderFile[] }>
    /** data は Base64。 */
    read(p: { id: string; path: string }): Promise<{ data: string }>
    readText(p: { id: string; path: string }): Promise<{ text: string }>
    /** data（Base64）か text を渡す。一時ファイルに書いてから置き換え、途中のフォルダは作る。 */
    write(p: { id: string; path: string; data?: string; text?: string }): Promise<null>
    /** ファイルかフォルダを消す。ごみ箱には移さない。 */
    remove(p: { id: string; path: string }): Promise<null>
    /** カードの表紙。image は中の画像のパス、text は説明 1 行。省略したものは消す。 */
    setCover(p: { id: string; image?: string; text?: string }): Promise<null>
  }
  search: {
    /** AI 検索。AI 機能と AI 検索が有効なときだけ使用できる。at は当たった区間の始まり（秒）。limit の既定は 20。 */
    content(p: { query: string; limit?: number }): Promise<(OpItem & { score: number; at?: number })[]>
    /** 文の埋め込みベクトル。AI 機能が有効なときだけ使用できる。 */
    embed(p: { text: string }): Promise<number[]>
  }
  export: {
    clipboard(p: { text: string }): Promise<null>
    /** 保存先をユーザーに選ばせて書き出す。data は Base64。選ばれなければ null。 */
    file(p: { name: string; data: string }): Promise<string | null>
  }
  app: {
    /** ウィンドウを表示する。id を指定すると、その素材かノートを開く。 */
    show(p?: { id?: string }): Promise<null>
    quit(): Promise<null>
  }
}
