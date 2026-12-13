/*
 * ライブラリを操作する口。名前と引数は CLI の JSON-RPC（app/src-tauri/core/src/ops/list.rs）と同じ。
 * スクリプトはアプリ本体と同じ権限で動くため、すべての操作を使用できる。
 * 書き換えた結果は、操作が終わったあとに画面の API の items と onChange に反映される。
 */

/** 項目が入っているいちばん内側のフォルダ。 */
export interface OpRef {
  id: string
  name: string
  /** 外側から順に並べたフォルダの名前を「 / 」でつないだもの。例：「秋の企画 / 下書き」 */
  path: string
}

/** 操作が返す項目。 */
export interface OpItem {
  id: string
  name: string
  /** 拡張子（小文字）。フォルダの素材は種類（<プラグイン ID>/<名前>）。 */
  ext: string
  type: 'note' | 'asset'
  /** ライブラリの直下（フォルダなし）なら null。 */
  folder: OpRef | null
  tags: string[]
  aliases: string[]
  memo: string
  url: string | null
  /** ファイルのパス。フォルダの素材はフォルダのパス。 */
  file: string
  /** 更新日時（ミリ秒）。 */
  mtime: number
  width?: number
  height?: number
}

/** 置き場所。省略するとライブラリの直下（フォルダなし）。 */
export interface OpPlace {
  /** フォルダの ID。 */
  folder?: string
}

/** 作るときに付けるもの。 */
export interface OpAdding extends OpPlace {
  tags?: string[]
}

/** フォルダ。 */
export interface OpFolder {
  /** 名前を変えても変わらない ID。 */
  id: string
  name: string
  /** 印のないフォルダは null、拡張フォルダは <プラグイン ID>/<名前>。 */
  type: string | null
  /** 親のフォルダの ID。ライブラリの直下なら null。 */
  parent: string | null
  /** 外側のフォルダから順の名前。最後はこのフォルダの name。 */
  path: string[]
  /** 直下の素材とノートの数。 */
  count: number
}

/** フォルダの素材の中のファイル。 */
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
      folders: number
      tags: number
    }>
  }
  items: {
    /** 更新順の一覧。query は名前・別名・メモ・ノートの本文で探す語（空白区切りで、すべてを含む項目）。limit の既定は 50。 */
    list(p?: {
      query?: string
      /** サブタグも含む。複数指定すると、すべてが付いている項目。 */
      tags?: string[]
      /** フォルダの ID。直下の項目だけ。空文字列なら、フォルダなしの項目。 */
      folder?: string
      /** folder の中のフォルダにある項目も含める。 */
      deep?: boolean
      type?: 'note' | 'asset'
      exts?: string[]
      limit?: number
      offset?: number
    }): Promise<{ total: number; items: OpItem[] }>
    get(p: { id: string }): Promise<OpItem>
    /**
     * ファイルかフォルダを取り込む。フォルダは中身ごとフォルダになり、.meta にフォルダの素材の種類があるフォルダは 1 件の素材になる。
     * move を省略すると設定の取り込み方に従う。
     */
    import(p: OpAdding & { paths: string[]; url?: string; move?: boolean }): Promise<{
      items: OpItem[]
      /** 取り込んで作ったフォルダ。 */
      folders: { id: string; name: string }[]
      skipped: number
      failed: string[]
    }>
    /** URL のファイルをダウンロードして取り込む。cookie はダウンロード元と同じホストにだけ送る。 */
    importUrl(p: OpAdding & { url: string; name?: string; referer?: string; cookie?: string }): Promise<OpItem>
    /** ページの URL をショートカットとして追加する。name を省略するとページのタイトルになる。 */
    addLink(p: OpAdding & { url: string; name?: string }): Promise<OpItem>
    /** data は Base64。name は拡張子つきのファイル名。 */
    importData(p: OpAdding & { name: string; data: string; url?: string }): Promise<OpItem>
    /** 素材のファイルの中身を置き換える。data は Base64。フォルダの素材には使えない。 */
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
    /** 削除済みに移す。アプリの削除済みから元に戻せる。 */
    delete(p: { id: string }): Promise<null>
    /** フォルダの素材を空で作る。type は自分の種類（<プラグイン ID>/<名前>）。名前が重なったら番号を付ける。 */
    create(p: OpAdding & { type: string; name: string }): Promise<OpItem>
    /** フォルダの素材の中のファイル。サブフォルダの中を含む。以下の中の読み書きは、自分の種類の素材だけに使える。 */
    files(p: { id: string }): Promise<{ files: OpFolderFile[] }>
    /** data は Base64。 */
    readFile(p: { id: string; path: string }): Promise<{ data: string }>
    readText(p: { id: string; path: string }): Promise<{ text: string }>
    /** data（Base64）か text を渡す。一時ファイルに書いてから置き換え、途中のフォルダは作る。 */
    writeFile(p: { id: string; path: string; data?: string; text?: string }): Promise<null>
    /** ファイルかフォルダを消す。ごみ箱には移さない。 */
    removeFile(p: { id: string; path: string }): Promise<null>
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
  folders: {
    /** すべてのフォルダ。type を指定すると、その種類だけ。 */
    list(p?: { type?: string }): Promise<{ folders: OpFolder[] }>
    /** folder の中に作る。名前が重なったら番号を付ける。type を省略すると印のないフォルダ。拡張フォルダは中を素材として扱う種類だけ。 */
    create(p: OpPlace & { name: string; type?: string }): Promise<OpFolder>
    rename(p: { id: string; name: string }): Promise<{ name: string }>
    /** 拡張フォルダの中身をひとつ上のフォルダに移してから、フォルダを .meta と一緒にごみ箱に移す。印のないフォルダは消せない。 */
    delete(p: { id: string }): Promise<null>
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
