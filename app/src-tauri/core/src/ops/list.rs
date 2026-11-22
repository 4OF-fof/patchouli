//! ライブラリを操作する口の一覧。WASM のホスト関数・スクリプトの API・CLI の JSON-RPC が同じ名前で呼ぶ。
//! CLI もこのファイルを読むので、std のほかは使わない。

/// CLI・拡張機能・ほかのアプリに許せる権限。並びは画面に出す順。
pub const REMOTE_PERMISSIONS: [&str; 9] = [
    "read.metadata",
    "read.note",
    "search.similar",
    "create.note",
    "write.note",
    "write.metadata",
    "create.asset",
    "delete.item",
    "app.window",
];

/// プラグインに許せる権限。
pub const PLUGIN_PERMISSIONS: [&str; 11] = [
    "read.metadata",
    "read.note",
    "read.asset",
    "search.similar",
    "create.note",
    "write.note",
    "write.metadata",
    "create.asset",
    "write.asset",
    "export.clipboard",
    "export.file",
];

pub fn permission_label(p: &str) -> &str {
    match p {
        "read.metadata" => "名前・タグなどの情報を読み取り",
        "read.note" => "ノートの本文を読み取り",
        "read.asset" => "素材のファイルを読み取り",
        "search.similar" => "AI で近いものを検索",
        "create.note" => "ノートを作成",
        "write.note" => "ノートの本文を書き換え",
        "write.metadata" => "名前・タグ・プロジェクトを変更",
        "create.asset" => "素材を追加",
        "write.asset" => "素材のファイルを置き換え",
        "export.clipboard" => "クリップボードにコピー",
        "export.file" => "ライブラリの外に書き出し",
        "delete.item" => "ごみ箱に移動",
        "app.window" => "ウィンドウを表示・アプリを終了",
        _ => p,
    }
}

/// 古い名前の権限を、いまの名前に読み替える。並びは REMOTE_PERMISSIONS の順にする。
pub fn upgrade_remote(list: &[String]) -> Vec<String> {
    let mut have: Vec<&str> = Vec::new();
    for p in list {
        match p.as_str() {
            "library" => have.extend(["read.metadata", "read.note", "search.similar"]),
            "notes" => have.extend(["create.note", "write.note"]),
            "edit" => have.push("write.metadata"),
            "assets" => have.push("create.asset"),
            "delete" => have.push("delete.item"),
            "window" => have.push("app.window"),
            p => have.push(p),
        }
    }
    REMOTE_PERMISSIONS
        .iter()
        .filter(|p| have.contains(p))
        .map(|p| (*p).to_owned())
        .collect()
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Str,
    /// 長い文字列。CLI では「-」を渡すと標準入力から読む
    Text,
    Int,
    Bool,
    /// 文字列の並び。CLI では同じオプションを繰り返す
    List,
}

/// 操作が届く範囲。プラグインに許すかどうかを決める。
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// id で指定した項目だけ
    Item,
    /// 新しく作るものだけ
    New,
    /// ライブラリ全体
    Library,
    /// ライブラリの外（ウィンドウ・クリップボード・ファイル・計算）
    Outside,
}

pub struct Param {
    /// JSON での名前
    pub name: &'static str,
    /// CLI のオプションの名前。位置で渡すものは、ヘルプに出す名前
    pub flag: &'static str,
    pub kind: Kind,
    pub required: bool,
    /// CLI で、オプションの名前を付けずに順に渡す
    pub positional: bool,
    pub help: &'static str,
}

pub struct Op {
    pub method: &'static str,
    /// CLI のコマンド。空なら CLI からは使わない
    pub cli: &'static [&'static str],
    pub permission: &'static str,
    pub reach: Reach,
    pub summary: &'static str,
    pub params: &'static [Param],
}

const fn arg(name: &'static str, kind: Kind, help: &'static str) -> Param {
    Param {
        name,
        flag: name,
        kind,
        required: true,
        positional: true,
        help,
    }
}

const fn opt_arg(name: &'static str, kind: Kind, help: &'static str) -> Param {
    Param {
        required: false,
        ..arg(name, kind, help)
    }
}

const fn opt(name: &'static str, flag: &'static str, kind: Kind, help: &'static str) -> Param {
    Param {
        name,
        flag,
        kind,
        required: false,
        positional: false,
        help,
    }
}

const fn need(name: &'static str, flag: &'static str, kind: Kind, help: &'static str) -> Param {
    Param {
        required: true,
        ..opt(name, flag, kind, help)
    }
}

const ID: Param = arg("id", Kind::Str, "素材かノートの ID");
const PROJECT: Param = opt(
    "project",
    "project",
    Kind::Str,
    "プロジェクト名。グループを指定したときは、グループのプロジェクトになります",
);
const GROUP: Param = opt("group", "group", Kind::Str, "グループの ID");
const TAGS: Param = opt("tags", "tag", Kind::List, "付けるタグ");
const URL: Param = opt(
    "url",
    "url",
    Kind::Str,
    "項目に記録する URL（取得元のページなど）",
);

pub const OPS: &[Op] = &[
    Op {
        method: "library.info",
        cli: &["info"],
        permission: "read.metadata",
        reach: Reach::Library,
        summary: "開いているライブラリの場所と件数を表示",
        params: &[],
    },
    Op {
        method: "items.list",
        cli: &["list"],
        permission: "read.metadata",
        reach: Reach::Library,
        summary: "素材とノートの一覧を更新順に表示",
        params: &[
            opt_arg(
                "query",
                Kind::Str,
                "名前・別名・メモ・ノートの本文で検索する語。空白で区切ると、すべてを含む項目",
            ),
            opt(
                "tags",
                "tag",
                Kind::List,
                "タグ。サブタグも含みます。複数指定すると、すべてが付いている項目",
            ),
            opt(
                "project",
                "project",
                Kind::Str,
                "プロジェクト名。空にすると、所属なしの項目",
            ),
            opt(
                "group",
                "group",
                Kind::Str,
                "グループの ID。サブグループの項目は含みません",
            ),
            opt(
                "type",
                "type",
                Kind::Str,
                "種類。note（ノート）か asset（素材）",
            ),
            opt("exts", "ext", Kind::List, "拡張子"),
            opt("limit", "limit", Kind::Int, "最大件数。既定は 50 件"),
            opt("offset", "offset", Kind::Int, "先頭から飛ばす件数"),
        ],
    },
    Op {
        method: "items.get",
        cli: &["show"],
        permission: "read.metadata",
        reach: Reach::Item,
        summary: "素材かノート 1 件の情報を表示",
        params: &[ID],
    },
    Op {
        method: "notes.read",
        cli: &["note", "read"],
        permission: "read.note",
        reach: Reach::Item,
        summary: "ノートの本文を表示",
        params: &[ID],
    },
    Op {
        method: "tags.list",
        cli: &["tags"],
        permission: "read.metadata",
        reach: Reach::Library,
        summary: "タグと件数の一覧を表示",
        params: &[],
    },
    Op {
        method: "projects.list",
        cli: &["projects"],
        permission: "read.metadata",
        reach: Reach::Library,
        summary: "プロジェクトとグループの一覧を表示",
        params: &[],
    },
    Op {
        method: "search.content",
        cli: &["search"],
        permission: "search.similar",
        reach: Reach::Library,
        summary: "AI 検索で、内容の近い項目を検索。AI 機能と AI 検索が有効なときだけ使用できます",
        params: &[
            arg("query", Kind::Text, "検索する内容"),
            opt("limit", "limit", Kind::Int, "最大件数。既定は 20 件"),
        ],
    },
    Op {
        method: "search.embed",
        cli: &[],
        permission: "search.similar",
        reach: Reach::Outside,
        summary: "文の埋め込みベクトルを計算。AI 機能が有効なときだけ使用できます",
        params: &[arg("text", Kind::Text, "計算する文")],
    },
    Op {
        method: "items.import",
        cli: &["import"],
        permission: "create.asset",
        reach: Reach::New,
        summary: "ファイルかフォルダを取り込み。フォルダはグループとして取り込みます",
        params: &[
            arg("paths", Kind::List, "ファイルかフォルダのパス"),
            PROJECT,
            GROUP,
            TAGS,
            URL,
            opt(
                "move",
                "move",
                Kind::Bool,
                "コピーせずに移動。指定しなければ、設定の取り込み方に従います",
            ),
        ],
    },
    Op {
        method: "items.importUrl",
        cli: &["import-url"],
        permission: "create.asset",
        reach: Reach::New,
        summary: "URL のファイル（画像など）をダウンロードして取り込み。項目の URL には、ダウンロード元を記録します",
        params: &[
            arg("url", Kind::Str, "http か https の URL"),
            opt(
                "name",
                "name",
                Kind::Str,
                "ファイル名。拡張子がなければ、ダウンロードした形式から付けます",
            ),
            PROJECT,
            GROUP,
            TAGS,
            opt(
                "referer",
                "referer",
                Kind::Str,
                "ダウンロードするときに送る Referer（取得元のページの URL）",
            ),
            opt(
                "cookie",
                "cookie",
                Kind::Text,
                "ダウンロードするときに送る Cookie。ダウンロード元と同じホストにだけ送ります",
            ),
        ],
    },
    Op {
        method: "items.addLink",
        cli: &["add-link"],
        permission: "create.asset",
        reach: Reach::New,
        summary: "ページの URL をショートカット（.url）として追加",
        params: &[
            arg("url", Kind::Str, "http か https の URL"),
            opt(
                "name",
                "name",
                Kind::Str,
                "名前。指定しなければ、ページのタイトルにします",
            ),
            PROJECT,
            GROUP,
            TAGS,
        ],
    },
    Op {
        method: "items.importData",
        cli: &[],
        permission: "create.asset",
        reach: Reach::New,
        summary: "Base64 で受け取ったファイルを取り込み",
        params: &[
            need("name", "name", Kind::Str, "拡張子つきのファイル名"),
            need("data", "data", Kind::Text, "ファイルの中身（Base64）"),
            PROJECT,
            GROUP,
            TAGS,
            URL,
        ],
    },
    Op {
        method: "items.replace",
        cli: &[],
        permission: "write.asset",
        reach: Reach::Item,
        summary: "素材のファイルの中身を、Base64 で受け取ったもので置き換え",
        params: &[
            ID,
            need("data", "data", Kind::Text, "ファイルの中身（Base64）"),
        ],
    },
    Op {
        method: "notes.create",
        cli: &["note", "create"],
        permission: "create.note",
        reach: Reach::New,
        summary: "ノートを作成",
        params: &[
            arg("name", Kind::Str, "ノートの名前"),
            opt("body", "body", Kind::Text, "本文"),
            PROJECT,
            GROUP,
            TAGS,
            URL,
        ],
    },
    Op {
        method: "notes.write",
        cli: &["note", "write"],
        permission: "write.note",
        reach: Reach::Item,
        summary: "ノートの本文を置き換え",
        params: &[ID, need("body", "body", Kind::Text, "新しい本文")],
    },
    Op {
        method: "notes.append",
        cli: &["note", "append"],
        permission: "write.note",
        reach: Reach::Item,
        summary: "ノートの本文の末尾に追記",
        params: &[ID, arg("text", Kind::Text, "追記する文")],
    },
    Op {
        method: "items.update",
        cli: &["update"],
        permission: "write.metadata",
        reach: Reach::Item,
        summary: "タグ・別名・メモ・URL を変更",
        params: &[
            ID,
            opt("addTags", "add-tag", Kind::List, "付けるタグ"),
            opt("removeTags", "remove-tag", Kind::List, "削除するタグ"),
            opt("addAliases", "add-alias", Kind::List, "追加する別名"),
            opt("removeAliases", "remove-alias", Kind::List, "削除する別名"),
            opt("memo", "memo", Kind::Text, "メモ。空にすると削除します"),
            opt(
                "url",
                "url",
                Kind::Str,
                "URL。空にすると削除します。ショートカット（.url）は、リンク先を書き換えます",
            ),
        ],
    },
    Op {
        method: "items.setTags",
        cli: &[],
        permission: "write.metadata",
        reach: Reach::Item,
        summary: "タグを、渡したものに置き換え",
        params: &[ID, need("tags", "tag", Kind::List, "付けるタグ")],
    },
    Op {
        method: "items.rename",
        cli: &["rename"],
        permission: "write.metadata",
        reach: Reach::Item,
        summary: "素材かノートの名前を変更。拡張子は変わりません",
        params: &[ID, arg("name", Kind::Str, "新しい名前")],
    },
    Op {
        method: "items.move",
        cli: &["move"],
        permission: "write.metadata",
        reach: Reach::Item,
        summary: "素材かノートを別のプロジェクトかグループに移動。どちらも指定しなければ所属なしに移します",
        params: &[ID, PROJECT, GROUP],
    },
    Op {
        method: "projects.create",
        cli: &["project", "create"],
        permission: "write.metadata",
        reach: Reach::Library,
        summary: "プロジェクトを作成",
        params: &[arg("name", Kind::Str, "プロジェクトの名前")],
    },
    Op {
        method: "projects.rename",
        cli: &["project", "rename"],
        permission: "write.metadata",
        reach: Reach::Library,
        summary: "プロジェクトの名前を変更",
        params: &[
            arg("from", Kind::Str, "現在の名前"),
            arg("to", Kind::Str, "新しい名前"),
        ],
    },
    Op {
        method: "groups.create",
        cli: &["group", "create"],
        permission: "write.metadata",
        reach: Reach::Library,
        summary: "グループを作成。グループを指定すると、そのサブグループとして作成します",
        params: &[arg("name", Kind::Str, "グループの名前"), PROJECT, GROUP],
    },
    Op {
        method: "tags.rename",
        cli: &["tag", "rename"],
        permission: "write.metadata",
        reach: Reach::Library,
        summary: "タグの名前を変更。サブタグと、項目に付いているタグも変更します",
        params: &[
            arg("from", Kind::Str, "現在の名前"),
            arg("to", Kind::Str, "新しい名前"),
        ],
    },
    Op {
        method: "items.delete",
        cli: &["delete"],
        permission: "delete.item",
        reach: Reach::Item,
        summary: "素材かノートをごみ箱に移動",
        params: &[ID],
    },
    Op {
        method: "projects.delete",
        cli: &["project", "delete"],
        permission: "delete.item",
        reach: Reach::Library,
        summary: "プロジェクトを解散。中の項目は所属なしに移し、フォルダと概要はごみ箱に移動します",
        params: &[arg("name", Kind::Str, "プロジェクトの名前")],
    },
    Op {
        method: "export.clipboard",
        cli: &[],
        permission: "export.clipboard",
        reach: Reach::Outside,
        summary: "文をクリップボードにコピー",
        params: &[arg("text", Kind::Text, "コピーする文")],
    },
    Op {
        method: "export.file",
        cli: &[],
        permission: "export.file",
        reach: Reach::Outside,
        summary: "Base64 で受け取ったファイルを、保存先を聞いてライブラリの外に書き出し",
        params: &[
            need("name", "name", Kind::Str, "拡張子つきのファイル名"),
            need("data", "data", Kind::Text, "ファイルの中身（Base64）"),
        ],
    },
    Op {
        method: "app.show",
        cli: &["open"],
        permission: "app.window",
        reach: Reach::Outside,
        summary: "ウィンドウを表示。ID を指定すると、その素材かノートを開きます",
        params: &[opt_arg("id", Kind::Str, "素材かノートの ID")],
    },
    Op {
        method: "app.quit",
        cli: &["quit"],
        permission: "app.window",
        reach: Reach::Outside,
        summary: "アプリを終了",
        params: &[],
    },
];

pub fn op(method: &str) -> Option<&'static Op> {
    OPS.iter().find(|o| o.method == method)
}

fn value_label(p: &Param) -> &'static str {
    match p.kind {
        Kind::Int => "数",
        Kind::Text => "文",
        _ => "値",
    }
}

/// CLI の書き方。例：patchouli note create <name> [--body <文>]
pub fn usage(command: &str, op: &Op) -> String {
    let mut s = format!("{command} {}", op.cli.join(" "));
    for p in op.params.iter().filter(|p| p.positional) {
        let more = if p.kind == Kind::List { "..." } else { "" };
        if p.required {
            s.push_str(&format!(" <{}>{more}", p.flag));
        } else {
            s.push_str(&format!(" [{}]{more}", p.flag));
        }
    }
    for p in op.params.iter().filter(|p| !p.positional) {
        let v = if p.kind == Kind::Bool {
            String::new()
        } else {
            format!(" <{}>", value_label(p))
        };
        let more = if p.kind == Kind::List { "..." } else { "" };
        if p.required {
            s.push_str(&format!(" --{}{v}", p.flag));
        } else {
            s.push_str(&format!(" [--{}{v}]{more}", p.flag));
        }
    }
    s
}

/// CLI のコマンドの一覧。ヘルプと skill に使う。
pub fn reference(command: &str) -> String {
    let mut s = String::new();
    for op in OPS.iter().filter(|o| !o.cli.is_empty()) {
        s.push_str(&format!("{}\n    {}\n", usage(command, op), op.summary));
        for p in op.params {
            let name = if p.positional {
                p.flag.to_owned()
            } else {
                format!("--{}", p.flag)
            };
            s.push_str(&format!("    {name}: {}\n", p.help));
        }
        s.push('\n');
    }
    s
}
