//! アプリ・CLI・拡張機能が使える操作の一覧。コアは権限を、CLI はコマンドとヘルプをここから作る。
//! ライブラリを扱う操作は、どれも params の `library`（ライブラリの ID）で対象を決める。

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Str,
    /// 長い文字列。CLI では「-」を渡すと標準入力から読む
    Text,
    Int,
    Bool,
    /// 文字列の並び。CLI では同じオプションを繰り返す
    List,
    /// JSON の値。CLI からは JSON の文字列で渡す
    Json,
}

/// 操作が届く範囲。
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Reach {
    /// ライブラリの中。params の library が要る
    Library,
    /// ライブラリの外（接続・コア）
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
    /// 渡すときに要る、操作の権限のほかの権限。空なら要らない
    pub permission: &'static str,
}

pub struct Op {
    pub method: &'static str,
    /// CLI のコマンド。空なら CLI からは使わない
    pub cli: &'static [&'static str],
    /// 要る権限。空ならつないだ口ならどれでも使える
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
        permission: "",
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
        permission: "",
    }
}

const fn need(name: &'static str, flag: &'static str, kind: Kind, help: &'static str) -> Param {
    Param {
        required: true,
        ..opt(name, flag, kind, help)
    }
}

const ID: Param = arg("id", Kind::Str, "素材かノートの ID");
const IDS: Param = arg("ids", Kind::List, "素材かノートの ID");
const PLACE: Param = opt(
    "folder",
    "folder",
    Kind::Str,
    "置き場のフォルダの ID。指定しなければ、ライブラリの直下（フォルダなし）",
);
const FOLDER: Param = arg("id", Kind::Str, "フォルダの ID");
const INNER: Param = need(
    "path",
    "path",
    Kind::Str,
    "フォルダの素材の中のパス。/ で区切る",
);
const ENTRY: Param = need("path", "path", Kind::Str, "アーカイブの中のパス");
const DATA: Param = need(
    "path",
    "path",
    Kind::Str,
    "アプリの置き場の中のパス。/ で区切る",
);
const JOB: Param = need(
    "job",
    "job",
    Kind::Int,
    "処理の番号。archive.stop で止めるときに使う",
);
const PASSWORD: Param = opt(
    "password",
    "password",
    Kind::Str,
    "アーカイブのパスワード。要るときと違うときは -32005 で失敗します",
);
const META: Param = need("meta", "meta", Kind::Str, "持ち主のいない .meta のパス");
const TAGS: Param = opt("tags", "tag", Kind::List, "付けるタグ");
const URL: Param = opt(
    "url",
    "url",
    Kind::Str,
    "項目に記録する URL（取得元のページなど）",
);
const PAGE: Param = opt(
    "page",
    "page",
    Kind::Str,
    "取得元のページの URL。ページがプライベートなアドレスでなければ、プライベートなアドレス（ループバック・LAN など）からは取得しません",
);
const USER_AGENT: Param = opt(
    "userAgent",
    "user-agent",
    Kind::Str,
    "取得するときに送る User-Agent。指定しなければ Patchouli/<版>",
);
const REFERER: Param = opt(
    "referer",
    "referer",
    Kind::Str,
    "ダウンロードするときに送る Referer（取得元のページの URL）",
);
const COOKIE: Param = Param {
    permission: "cookie.send",
    ..opt(
        "cookie",
        "cookie",
        Kind::Text,
        "ダウンロードするときに送る Cookie。ダウンロード元と同じホストにだけ送ります。権限 cookie.send が要ります",
    )
};
const ACCEPT: Param = opt(
    "accept",
    "accept",
    Kind::Str,
    "ダウンロードするときに送る Accept",
);
const DUPLICATE: Param = opt(
    "duplicate",
    "duplicate",
    Kind::Str,
    "保存先に内容が同じ素材があるときの扱い。both（取り込む。既定）・use（取り込まずに、その素材に tags を追加）・skip（取り込まない）。use と skip で取り込まなかったときは、その素材に duplicate: true を付けて返します",
);
const FALLBACK: Param = opt(
    "fallback",
    "fallback",
    Kind::Str,
    "名前の手がかりがほかにないときの名前",
);
const EXPECT: Param = opt(
    "expect",
    "expect",
    Kind::Str,
    "image・audio・video。中身が HTML・JSON・SVG 以外の XML・ただの文字なら取り込まずに失敗します",
);
const CUSTOM: Param = opt(
    "custom",
    "custom",
    Kind::Json,
    "項目に付ける、この口の名前空間の値。items.update の custom と同じ",
);
const UPLOAD: Param = need(
    "upload",
    "upload",
    Kind::Str,
    "uploads.begin か uploads.fetch が返した ID",
);
const PURGE: Param = opt(
    "purgeTrashed",
    "purge-trashed",
    Kind::Bool,
    "削除済みに同じ名前のものがあれば、そちらを完全に削除してから置く。指定しなければ確かめを求めて失敗します",
);
const PURGE_BESIDE: Param = opt(
    "purgeTrashed",
    "purge-trashed",
    Kind::Bool,
    "削除済みに同じ名前のものがあれば、そちらを完全に削除してから置く。指定しなければ、削除済みは残して番号を付けた名前で置きます",
);

pub const OPS: &[Op] = &[
    Op {
        method: "libraries.list",
        cli: &["libraries"],
        permission: "",
        reach: Reach::Outside,
        summary: "使えるライブラリの ID と名前を表示",
        params: &[],
    },
    Op {
        method: "libraries.request",
        cli: &[],
        permission: "",
        reach: Reach::Outside,
        summary: "ほかのライブラリを使う許可を求める。コアの窓で確かめるまで待ちます",
        params: &[opt(
            "libraries",
            "library",
            Kind::List,
            "ライブラリの ID。指定しなければ、すべてのライブラリ",
        )],
    },
    Op {
        method: "permissions.request",
        cli: &[],
        permission: "",
        reach: Reach::Outside,
        summary: "権限の追加を求める。まだ許可していない権限があれば、コアの窓で確かめるまで待ちます。この接続に許可された権限を返します",
        params: &[need("permissions", "permission", Kind::List, "求める権限")],
    },
    Op {
        method: "library.open",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "ライブラリを開く。開いているあいだ、コアがサムネイルを作り、フォルダを監視します",
        params: &[],
    },
    Op {
        method: "library.info",
        cli: &["info"],
        permission: "item.read",
        reach: Reach::Library,
        summary: "ライブラリの ID・名前・場所と件数を表示",
        params: &[],
    },
    Op {
        method: "library.seal",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "アプリがライブラリの外に置く文を、秘匿ライブラリの鍵で暗号化",
        params: &[need("text", "text", Kind::Text, "暗号化する文")],
    },
    Op {
        method: "library.unseal",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "library.seal の暗号文を元の文に戻す。戻せるのは、暗号化したアプリだけです",
        params: &[need(
            "text",
            "text",
            Kind::Text,
            "library.seal が返した暗号文",
        )],
    },
    Op {
        method: "items.snapshot",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "すべての項目・フォルダ・タグの説明・扱える形式。以後の変更は library.changed で届きます",
        params: &[],
    },
    Op {
        method: "items.list",
        cli: &["list"],
        permission: "item.read",
        reach: Reach::Library,
        summary: "素材とノートの一覧を表示。検索する語があれば一致の強い順、なければ更新順",
        params: &[
            opt_arg(
                "query",
                Kind::Str,
                "検索する語。#タグ・@フォルダ・.拡張子・-除く語も使えます",
            ),
            opt(
                "tags",
                "tag",
                Kind::List,
                "タグ。サブタグも含みます。複数指定すると、すべてが付いている項目",
            ),
            opt(
                "folder",
                "folder",
                Kind::Str,
                "フォルダの ID。直下の項目だけを表示します。空にすると、フォルダなしの項目",
            ),
            opt(
                "deep",
                "deep",
                Kind::Bool,
                "フォルダの中のフォルダにある項目も含める",
            ),
            opt(
                "type",
                "type",
                Kind::Str,
                "種類。note（ノート）か asset（素材）",
            ),
            opt("exts", "ext", Kind::List, "拡張子"),
            opt(
                "condition",
                "condition",
                Kind::Json,
                "絞り込みの条件（スマートフォルダの条件と同じ形）",
            ),
            opt(
                "sort",
                "sort",
                Kind::Str,
                "並べ方。moved（更新が新しい順）・name（名前順）・kind（ノートを先にして種類順）",
            ),
            opt("limit", "limit", Kind::Int, "最大件数。既定は 50 件"),
            opt("offset", "offset", Kind::Int, "先頭から飛ばす件数"),
        ],
    },
    Op {
        method: "items.search",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "検索バーの語と絞り込みで項目を探し、一致の強い順の ID と一致した範囲を返す",
        params: &[
            need("query", "query", Kind::Str, "検索する語"),
            opt("chips", "chip", Kind::Json, "確定した絞り込みの札"),
            opt(
                "opened",
                "opened",
                Kind::List,
                "最近開いた項目の ID。同じ強さなら先にする",
            ),
        ],
    },
    Op {
        method: "items.candidates",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "打ちかけの #・@・. の語に合う札の候補",
        params: &[
            need("typing", "typing", Kind::Str, "打ちかけの語"),
            opt("chips", "chip", Kind::Json, "確定した絞り込みの札"),
        ],
    },
    Op {
        method: "items.match",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "絞り込みの条件（スマートフォルダ）に合う項目の ID を、並べ方の順に返す",
        params: &[
            need("condition", "condition", Kind::Json, "絞り込みの条件"),
            opt("sort", "sort", Kind::Str, "並べ方"),
        ],
    },
    Op {
        method: "items.get",
        cli: &["show"],
        permission: "item.read",
        reach: Reach::Library,
        summary: "素材かノート 1 件の情報を表示",
        params: &[ID],
    },
    Op {
        method: "notes.read",
        cli: &["note", "read"],
        permission: "note.read",
        reach: Reach::Library,
        summary: "ノートの本文を表示",
        params: &[ID],
    },
    Op {
        method: "tags.list",
        cli: &["tags"],
        permission: "item.read",
        reach: Reach::Library,
        summary: "タグと件数の一覧を表示",
        params: &[],
    },
    Op {
        method: "folders.list",
        cli: &["folders"],
        permission: "item.read",
        reach: Reach::Library,
        summary: "フォルダの ID・名前・親・直下の項目数の一覧を表示",
        params: &[],
    },
    Op {
        method: "trash.list",
        cli: &["trash"],
        permission: "item.read",
        reach: Reach::Library,
        summary: "削除済みの項目の一覧を、削除した日時の新しい順に表示",
        params: &[opt_arg(
            "query",
            Kind::Str,
            "検索する語。#タグ・@フォルダ・.拡張子・-除く語も使えます",
        )],
    },
    Op {
        method: "search.content",
        cli: &["search"],
        permission: "ai.search",
        reach: Reach::Library,
        summary: "AI 検索で、内容の近い項目を検索。AI 機能と AI 検索が有効なときだけ使用できます",
        params: &[
            arg("query", Kind::Text, "検索する内容"),
            opt("ids", "id", Kind::List, "検索の対象にする項目の ID"),
            opt("limit", "limit", Kind::Int, "最大件数。既定は 20 件"),
        ],
    },
    Op {
        method: "search.near",
        cli: &[],
        permission: "ai.search",
        reach: Reach::Library,
        summary: "AI で内容の近い項目を探す",
        params: &[
            ID,
            opt("limit", "limit", Kind::Int, "最大件数。既定は 20 件"),
        ],
    },
    Op {
        method: "tags.suggest",
        cli: &[],
        permission: "ai.search",
        reach: Reach::Library,
        summary: "AI のタグの候補",
        params: &[IDS],
    },
    Op {
        method: "folders.suggest",
        cli: &[],
        permission: "ai.search",
        reach: Reach::Library,
        summary: "AI で、項目を振り分けるフォルダを選ぶ",
        params: &[
            IDS,
            need("into", "into", Kind::List, "振り分け先のフォルダの ID"),
        ],
    },
    Op {
        method: "items.import",
        cli: &["import"],
        permission: "asset.create",
        reach: Reach::Library,
        summary: "ファイルかフォルダをコピーして取り込み。フォルダは、中身ごとフォルダとして取り込みます。.meta に種類（patchouli-folder-type）のあるフォルダは、1 つの素材として取り込みます",
        params: &[
            arg("paths", Kind::List, "ファイルかフォルダのパス"),
            PLACE,
            TAGS,
            URL,
            PURGE,
        ],
    },
    Op {
        method: "items.inspectDrop",
        cli: &[],
        permission: "asset.create",
        reach: Reach::Library,
        summary: "取り込む前に、ドロップしたパスがどう取り込まれるかを調べる",
        params: &[arg("paths", Kind::List, "ファイルかフォルダのパス")],
    },
    Op {
        method: "items.importUrl",
        cli: &["import-url"],
        permission: "asset.create",
        reach: Reach::Library,
        summary: "URL のファイル（画像など）をダウンロードして取り込み。項目の URL には、page か、なければダウンロード元を記録します。返す項目には、リダイレクトをたどったあとの URL（final）を足します",
        params: &[
            arg("url", Kind::Str, "http か https の URL"),
            opt(
                "name",
                "name",
                Kind::Str,
                "ファイル名。指定しなければ、応答の Content-Disposition・リダイレクト後の URL・url・fallback の順に決めます。拡張子は中身の形式に合わせます",
            ),
            PLACE,
            TAGS,
            PAGE,
            REFERER,
            COOKIE,
            USER_AGENT,
            ACCEPT,
            FALLBACK,
            EXPECT,
            DUPLICATE,
            CUSTOM,
            PURGE_BESIDE,
        ],
    },
    Op {
        method: "items.addLink",
        cli: &["add-link"],
        permission: "asset.create",
        reach: Reach::Library,
        summary: "ページの URL をショートカット（.url）として追加",
        params: &[
            arg("url", Kind::Str, "http か https の URL"),
            opt(
                "name",
                "name",
                Kind::Str,
                "名前。指定しなければ、ページのタイトルにします",
            ),
            PLACE,
            TAGS,
            PAGE,
            USER_AGENT,
            PURGE_BESIDE,
        ],
    },
    Op {
        method: "items.importData",
        cli: &[],
        permission: "asset.create",
        reach: Reach::Library,
        summary: "Base64 か、uploads で分けて送ったファイルを取り込み。拡張子は中身の形式に合わせます",
        params: &[
            opt(
                "name",
                "name",
                Kind::Str,
                "拡張子付きのファイル名。指定しなければ、disposition・final・file・fallback の順に決めます",
            ),
            opt("data", "data", Kind::Text, "ファイルの中身（Base64）"),
            opt(
                "upload",
                "upload",
                Kind::Str,
                "data の代わりに、uploads.begin か uploads.fetch が返した ID。取り込んだら消えます",
            ),
            PLACE,
            TAGS,
            URL,
            opt(
                "disposition",
                "disposition",
                Kind::Str,
                "応答の Content-Disposition の値",
            ),
            opt(
                "final",
                "final",
                Kind::Str,
                "リダイレクトをたどったあとのファイルの URL",
            ),
            opt("file", "file", Kind::Str, "求めたファイルの URL"),
            FALLBACK,
            opt(
                "type",
                "type",
                Kind::Str,
                "応答の Content-Type。中身から形式が分からないときの拡張子に使います",
            ),
            EXPECT,
            DUPLICATE,
            CUSTOM,
            PURGE_BESIDE,
        ],
    },
    Op {
        method: "items.duplicates",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "uploads で送ったファイルと内容が同じ素材を返す。upload は消しません",
        params: &[UPLOAD],
    },
    Op {
        method: "uploads.begin",
        cli: &[],
        permission: "asset.create",
        reach: Reach::Outside,
        summary: "ファイルを分けて送り始める。返す upload を items.importData に渡して取り込みます。接続が切れたときと、10 分続きが届かないときは捨てます",
        params: &[],
    },
    Op {
        method: "uploads.append",
        cli: &[],
        permission: "asset.create",
        reach: Reach::Outside,
        summary: "分けて送るファイルの続きを書き足す。書き足したあとの大きさを返します",
        params: &[
            UPLOAD,
            need(
                "offset",
                "offset",
                Kind::Int,
                "書き足す位置。今の大きさと違えば失敗します",
            ),
            need(
                "data",
                "data",
                Kind::Text,
                "書き足す中身（Base64）。1 回 8 MB まで",
            ),
        ],
    },
    Op {
        method: "uploads.cancel",
        cli: &[],
        permission: "asset.create",
        reach: Reach::Outside,
        summary: "分けて送っているファイルを捨てる",
        params: &[UPLOAD],
    },
    Op {
        method: "uploads.fetch",
        cli: &[],
        permission: "asset.create",
        reach: Reach::Outside,
        summary: "URL のファイルをダウンロードし、分けて送ったファイルと同じく upload として持つ。items.importUrl と同じ決まりで取得します。返すものには、リダイレクトをたどったあとの URL（final）と、応答の Content-Type（type）・Content-Disposition（disposition）を足します",
        params: &[
            arg("url", Kind::Str, "http か https の URL"),
            PAGE,
            REFERER,
            COOKIE,
            USER_AGENT,
            ACCEPT,
        ],
    },
    Op {
        method: "items.replace",
        cli: &[],
        permission: "asset.write",
        reach: Reach::Library,
        summary: "素材のファイルの中身を置き換え。path か data（Base64）で渡す",
        params: &[
            ID,
            opt("path", "path", Kind::Str, "置き換えるファイルのパス"),
            opt("data", "data", Kind::Text, "ファイルの中身（Base64）"),
        ],
    },
    Op {
        method: "items.create",
        cli: &[],
        permission: "asset.create",
        reach: Reach::Library,
        summary: "フォルダの素材を空で作成。名前が重なったら番号を付けます",
        params: &[
            need("kind", "kind", Kind::Str, "種類（<プラグイン ID>/<名前>）"),
            arg("name", Kind::Str, "名前"),
            PLACE,
            TAGS,
        ],
    },
    Op {
        method: "items.files",
        cli: &[],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "フォルダの素材の中のファイルの一覧（サブフォルダの中を含む）",
        params: &[ID],
    },
    Op {
        method: "items.readFile",
        cli: &[],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "フォルダの素材の中のファイルを Base64 で読み取り",
        params: &[ID, INNER],
    },
    Op {
        method: "items.writeFile",
        cli: &[],
        permission: "asset.write",
        reach: Reach::Library,
        summary: "フォルダの素材の中にファイルを書き込み。途中のフォルダは作成します",
        params: &[
            ID,
            INNER,
            opt("data", "data", Kind::Text, "ファイルの中身（Base64）"),
            opt("text", "text", Kind::Text, "ファイルの中身（文字列）"),
        ],
    },
    Op {
        method: "items.removeFile",
        cli: &[],
        permission: "asset.write",
        reach: Reach::Library,
        summary: "フォルダの素材の中のファイルかフォルダを削除",
        params: &[ID, INNER],
    },
    Op {
        method: "data.list",
        cli: &[],
        permission: "",
        reach: Reach::Library,
        summary: "アプリの置き場にあるファイルの一覧",
        params: &[],
    },
    Op {
        method: "data.read",
        cli: &[],
        permission: "",
        reach: Reach::Library,
        summary: "アプリの置き場のファイルを Base64 で読み取り",
        params: &[DATA],
    },
    Op {
        method: "data.write",
        cli: &[],
        permission: "",
        reach: Reach::Library,
        summary: "アプリの置き場にファイルを書き込み。途中のフォルダは作成します",
        params: &[
            DATA,
            opt("data", "data", Kind::Text, "ファイルの中身（Base64）"),
            opt("text", "text", Kind::Text, "ファイルの中身（文字列）"),
        ],
    },
    Op {
        method: "data.remove",
        cli: &[],
        permission: "",
        reach: Reach::Library,
        summary: "アプリの置き場のファイルかフォルダを削除。なければ何もしません",
        params: &[DATA],
    },
    Op {
        method: "thumbs.custom",
        cli: &[],
        permission: "asset.write",
        reach: Reach::Library,
        summary: "独自のサムネイルを設定する。path と data のどちらも渡さなければ外す",
        params: &[
            ID,
            opt("path", "path", Kind::Str, "サムネイルにする画像のパス"),
            opt("data", "data", Kind::Text, "サムネイルにする画像（Base64）"),
            opt(
                "jacket",
                "jacket",
                Kind::Bool,
                "音声ではジャケットにも使う。.mp3 と .flac はファイルのタグに書き込む",
            ),
        ],
    },
    Op {
        method: "items.view",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "素材の見せ方（プラグインの view）",
        params: &[ID],
    },
    Op {
        method: "items.details",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "項目ごとの、ファイルの大きさと詳細欄の行。ids の順に返す",
        params: &[IDS],
    },
    Op {
        method: "items.inspections",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "詳細欄に足す、プラグインの inspect の節",
        params: &[ID],
    },
    Op {
        method: "items.filters",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "素材の ID ごとの、プラグインが付けた絞り込みの値",
        params: &[],
    },
    Op {
        method: "items.decoded",
        cli: &[],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "アプリが表示できる PNG にした素材（Base64）",
        params: &[ID],
    },
    Op {
        method: "items.waveform",
        cli: &[],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "音声の素材の波形（Base64）",
        params: &[ID],
    },
    Op {
        method: "items.export",
        cli: &["export"],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "項目を書き出す。1 件はそのままのファイル、2 件以上は ZIP にする",
        params: &[
            IDS,
            need("to", "to", Kind::Str, "書き出し先のパス"),
            opt(
                "noteAssets",
                "note-assets",
                Kind::Bool,
                "ノートがリンクしている素材も書き出す。既定は true",
            ),
            opt(
                "linkedNotes",
                "linked-notes",
                Kind::Bool,
                "ノートがリンクしているノートも書き出す。既定は false",
            ),
        ],
    },
    Op {
        method: "links.page",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "URL のページの題名・説明・画像",
        params: &[need("url", "url", Kind::Str, "ページの URL")],
    },
    Op {
        method: "links.thumbnail",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "URL のサムネイル（Base64）",
        params: &[need("url", "url", Kind::Str, "ページの URL")],
    },
    Op {
        method: "archive.entries",
        cli: &[],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "アーカイブの中のものの一覧",
        params: &[ID, PASSWORD, JOB],
    },
    Op {
        method: "archive.extract",
        cli: &[],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "アーカイブの中のものを取り出し、ID とパスを返す",
        params: &[ID, ENTRY, PASSWORD, JOB],
    },
    Op {
        method: "archive.text",
        cli: &[],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "取り出したものを文字列として読む",
        params: &[ID, ENTRY],
    },
    Op {
        method: "archive.waveform",
        cli: &[],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "アーカイブの中の音声の波形（Base64）",
        params: &[ID, ENTRY],
    },
    Op {
        method: "archive.thumbnails",
        cli: &[],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "アーカイブの中のもののサムネイルを作る。できたものから thumbnail の知らせで届く",
        params: &[
            ID,
            need("paths", "path", Kind::List, "アーカイブの中のパス"),
            PASSWORD,
            JOB,
        ],
    },
    Op {
        method: "archive.stop",
        cli: &[],
        permission: "asset.read",
        reach: Reach::Library,
        summary: "job のアーカイブの処理を止める",
        params: &[JOB],
    },
    Op {
        method: "orphans.relink",
        cli: &[],
        permission: "item.write",
        reach: Reach::Library,
        summary: "持ち主のいない .meta を、別の項目のものとして付け直す",
        params: &[
            META,
            need(
                "to",
                "to",
                Kind::Str,
                "付け直す先の名前。orphans の candidates のどれか",
            ),
        ],
    },
    Op {
        method: "orphans.discard",
        cli: &[],
        permission: "item.delete",
        reach: Reach::Library,
        summary: "持ち主のいない .meta を捨てる",
        params: &[META],
    },
    Op {
        method: "work.snapshot",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "サムネイル・波形・inspect を待っているか作っている項目の ID と、ライブラリを確かめ直しているか。以後の変化は work で届きます",
        params: &[],
    },
    Op {
        method: "work.request",
        cli: &[],
        permission: "item.read",
        reach: Reach::Library,
        summary: "サムネイルなどを先に作るよう頼む。priority は high・normal・low",
        params: &[
            IDS,
            opt("priority", "priority", Kind::Str, "優先度。既定は high"),
        ],
    },
    Op {
        method: "notes.create",
        cli: &["note", "create"],
        permission: "note.create",
        reach: Reach::Library,
        summary: "ノートを作成。名前を指定しなければ「新しいノート」に番号を付けます",
        params: &[
            opt_arg("name", Kind::Str, "ノートの名前"),
            opt("body", "body", Kind::Text, "本文"),
            PLACE,
            TAGS,
            URL,
            PURGE,
        ],
    },
    Op {
        method: "notes.write",
        cli: &["note", "write"],
        permission: "note.write",
        reach: Reach::Library,
        summary: "ノートの本文を置き換え。同時編集中なら差分にして流します",
        params: &[ID, need("body", "body", Kind::Text, "新しい本文")],
    },
    Op {
        method: "notes.append",
        cli: &["note", "append"],
        permission: "note.write",
        reach: Reach::Library,
        summary: "ノートの本文の末尾に追記",
        params: &[ID, arg("text", Kind::Text, "追記するテキスト")],
    },
    Op {
        method: "notes.join",
        cli: &[],
        permission: "note.write",
        reach: Reach::Library,
        summary: "ノートの同時編集に加わる。Yjs の状態（Base64）を返し、以後の更新は note.update で届きます",
        params: &[ID],
    },
    Op {
        method: "notes.update",
        cli: &[],
        permission: "note.write",
        reach: Reach::Library,
        summary: "同時編集中のノートに、Yjs の更新（Base64）を送る",
        params: &[
            ID,
            need("update", "update", Kind::Text, "Yjs の更新（Base64）"),
        ],
    },
    Op {
        method: "notes.awareness",
        cli: &[],
        permission: "note.write",
        reach: Reach::Library,
        summary: "同時編集中のノートで、自分のカーソルを知らせる",
        params: &[ID, need("state", "state", Kind::Json, "カーソルなど")],
    },
    Op {
        method: "notes.leave",
        cli: &[],
        permission: "note.write",
        reach: Reach::Library,
        summary: "ノートの同時編集から抜ける",
        params: &[ID],
    },
    Op {
        method: "items.update",
        cli: &["update"],
        permission: "item.write",
        reach: Reach::Library,
        summary: "タグ・別名・メモ・URL・アプリごとの値を変更。タグと別名は足す・外すで送ります",
        params: &[
            IDS,
            opt("addTags", "add-tag", Kind::List, "付けるタグ"),
            opt("removeTags", "remove-tag", Kind::List, "削除するタグ"),
            opt("addAliases", "add-alias", Kind::List, "追加する別名"),
            opt("removeAliases", "remove-alias", Kind::List, "削除する別名"),
            opt(
                "memo",
                "memo",
                Kind::Text,
                "素材のメモ。空にすると削除します。ノートには付けられません",
            ),
            opt(
                "url",
                "url",
                Kind::Str,
                "URL。空にすると削除します。ショートカット（.url）は、リンク先を書き換えます",
            ),
            opt(
                "custom",
                "custom",
                Kind::Json,
                "アプリごとの値のオブジェクト。送ったキーだけを書き換え、値が null のキーは削除します",
            ),
        ],
    },
    Op {
        method: "items.rename",
        cli: &["rename"],
        permission: "item.write",
        reach: Reach::Library,
        summary: "素材かノートの名前を変更。拡張子は変わりません",
        params: &[ID, arg("name", Kind::Str, "新しい名前"), PURGE],
    },
    Op {
        method: "items.move",
        cli: &["move"],
        permission: "item.write",
        reach: Reach::Library,
        summary: "素材かノートを別のフォルダに移動。フォルダを指定しなければ、ライブラリの直下（フォルダなし）に移動します",
        params: &[IDS, PLACE, PURGE],
    },
    Op {
        method: "items.delete",
        cli: &["delete"],
        permission: "item.delete",
        reach: Reach::Library,
        summary: "素材かノートを削除済みにする",
        params: &[IDS],
    },
    Op {
        method: "trash.restore",
        cli: &["restore"],
        permission: "item.delete",
        reach: Reach::Library,
        summary: "削除済みの項目を戻す",
        params: &[IDS],
    },
    Op {
        method: "trash.purge",
        cli: &["purge"],
        permission: "item.delete",
        reach: Reach::Library,
        summary: "削除済みの項目を完全に削除する。ID を指定しなければ、すべて",
        params: &[opt_arg("ids", Kind::List, "削除済みの項目の ID")],
    },
    Op {
        method: "folders.create",
        cli: &["folder", "create"],
        permission: "item.write",
        reach: Reach::Library,
        summary: "フォルダを作成。名前が重なったら番号を付けます",
        params: &[arg("name", Kind::Str, "フォルダの名前"), PLACE],
    },
    Op {
        method: "folders.rename",
        cli: &["folder", "rename"],
        permission: "item.write",
        reach: Reach::Library,
        summary: "フォルダの名前を変更",
        params: &[FOLDER, arg("name", Kind::Str, "新しい名前")],
    },
    Op {
        method: "folders.move",
        cli: &["folder", "move"],
        permission: "item.write",
        reach: Reach::Library,
        summary: "フォルダを別のフォルダに移動",
        params: &[FOLDER, PLACE],
    },
    Op {
        method: "folders.delete",
        cli: &["folder", "delete"],
        permission: "item.delete",
        reach: Reach::Library,
        summary: "フォルダを削除。contents が delete なら中身ごと削除済みにし、keep なら中身を 1 つ上のフォルダに移してから、空のフォルダを削除済みにします",
        params: &[
            FOLDER,
            need(
                "contents",
                "contents",
                Kind::Str,
                "中身の扱い。delete（まとめて削除）か keep（1 つ上に移す）",
            ),
        ],
    },
    Op {
        method: "tags.rename",
        cli: &["tag", "rename"],
        permission: "item.write",
        reach: Reach::Library,
        summary: "タグの名前を変更。サブタグと、項目に付いているタグも変更します",
        params: &[
            arg("from", Kind::Str, "現在の名前"),
            arg("to", Kind::Str, "新しい名前"),
            opt(
                "keepFrom",
                "keep-from",
                Kind::Bool,
                "変更先のタグがすでにあるとき、変更先ではなく元のタグの概要を残す",
            ),
        ],
    },
    Op {
        method: "tags.cover",
        cli: &[],
        permission: "item.write",
        reach: Reach::Library,
        summary: "タグの説明を設定する。cover を渡さなければ外す",
        params: &[
            need("tag", "tag", Kind::Str, "タグ"),
            opt("cover", "cover", Kind::Json, "タグの説明"),
        ],
    },
    Op {
        method: "settings.get",
        cli: &[],
        permission: "settings.read",
        reach: Reach::Outside,
        summary: "コアの設定を読む",
        params: &[],
    },
    Op {
        method: "settings.set",
        cli: &[],
        permission: "settings.write",
        reach: Reach::Outside,
        summary: "コアの設定を変える。渡した欄だけを書き換えます",
        params: &[need("patch", "patch", Kind::Json, "書き換える欄")],
    },
    Op {
        method: "subscribe",
        cli: &[],
        permission: "",
        reach: Reach::Outside,
        summary: "コアからの知らせを購読する",
        params: &[need("events", "event", Kind::List, "知らせの名前")],
    },
    Op {
        method: "notice.show",
        cli: &[],
        permission: "",
        reach: Reach::Outside,
        summary: "知らせをコアの Popup で出す",
        params: &[
            need("text", "text", Kind::Text, "知らせる文"),
            opt("level", "level", Kind::Str, "info・warn・error"),
        ],
    },
    Op {
        method: "window.show",
        cli: &["window"],
        permission: "",
        reach: Reach::Outside,
        summary: "コアの窓を出す",
        params: &[opt_arg(
            "section",
            Kind::Str,
            "開く所。libraries・work・clients・plugins・ai・settings",
        )],
    },
];

pub fn op(method: &str) -> Option<&'static Op> {
    OPS.iter().find(|o| o.method == method)
}

fn value_label(p: &Param) -> &'static str {
    match p.kind {
        Kind::Int => "整数",
        Kind::Text => "テキスト",
        Kind::Json => "JSON",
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
    if op.reach == Reach::Library {
        s.push_str(" --library <ID か名前>");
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
