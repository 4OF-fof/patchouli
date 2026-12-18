//! Patchouli のコアを操作する CLI。ブラウザの拡張機能から呼ぶ Native Messaging のホストも兼ねる。

mod browser;

use std::io::{self, Read, Write};
use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

use patchouli_proto::client::Client;
use patchouli_proto::ops::{self, Kind, OPS, Op, Param, Reach};
use patchouli_proto::{
    ClientKind, EVENT_METHOD, Event, HELLO, RpcError, SUBSCRIBE, WINDOW_SHOW, code,
    known_permissions, locate, protocol_text,
};
use serde_json::{Map, Value, json};

const VERSION: &str = env!("CARGO_PKG_VERSION");
const COMMAND: &str = "patchouli";
/// コアを起動してから、つながるまで待つ長さ。
const CORE_WAIT: Duration = Duration::from_secs(30);
/// Native Messaging でブラウザに返せる大きさ。
const NATIVE_LIMIT: usize = 1 << 20;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // Chromium 系は拡張機能の origin を、Firefox はホストの記述のパスと拡張機能の ID を渡して起動する
    if let Some(first) = args.first() {
        if let Some(rest) = first.strip_prefix("chrome-extension://") {
            return native(rest.trim_end_matches('/'), false);
        }
        if args.len() >= 2 && first.ends_with(".json") && Path::new(first).is_file() {
            return native(&args[1], true);
        }
    }
    match args.first().map(String::as_str) {
        None | Some("help" | "--help" | "-h") => {
            help(args.get(1..).unwrap_or_default());
            ExitCode::SUCCESS
        }
        Some("--version" | "-V" | "version") => {
            println!("{COMMAND} {VERSION}");
            ExitCode::SUCCESS
        }
        _ => run(&args),
    }
}

/// コアにつなぐ。動いていなければ起動する。
fn connect(on_event: impl Fn(Event) + Send + 'static) -> Result<Client, RpcError> {
    locate::ensure_core(CORE_WAIT).map_err(|e| RpcError::new(code::FAILED, e))?;
    Client::connect(on_event, || {}).map_err(|e| {
        RpcError::new(
            code::FAILED,
            format!("Patchouli のコアへの接続に失敗しました：{e}"),
        )
    })
}

/// hello で名乗る。what は口の版が合わないときの文の主語。
fn greet(client: &Client, hello: Value, what: &str) -> Result<Value, RpcError> {
    let sent = hello
        .get("protocol")
        .and_then(Value::as_str)
        .map_or_else(protocol_text, str::to_owned);
    client.call(HELLO, hello).map_err(|mut e| {
        if e.code == code::PROTOCOL {
            e.message = format!("{what}（{sent}）が Patchouli のコアと異なるため、接続できません");
        }
        e
    })
}

fn help(words: &[String]) {
    let found = (!words.is_empty())
        .then(|| {
            OPS.iter()
                .find(|o| !o.cli.is_empty() && o.cli.iter().eq(words.iter()))
        })
        .flatten();
    if let Some(op) = found {
        println!("{}\n    {}", ops::usage(COMMAND, op), op.summary);
        for p in op.params {
            println!("    {}: {}", flag_name(p), p.help);
        }
        return;
    }
    println!("Patchouli の CLI {VERSION}\n");
    println!("使い方: {COMMAND} <コマンド> [引数] --library <ID か名前> [--json]\n");
    println!(
        "Patchouli のコアに接続して、ライブラリを操作します。コアが起動していなければ起動します。"
    );
    println!(
        "初めて接続するときと、まだ許可していないライブラリを指定したときは、Patchouli のウィンドウで許可を求め、許可されるまで待ちます。"
    );
    println!(
        "ライブラリを操作するコマンドには、--library が必要です。名前で指定できるのは、許可済みのライブラリのみです。"
    );
    println!(
        "--json を付けると、結果を JSON で表示します。テキストを受け取るオプションに「-」を渡すと、標準入力から読み込みます。\n"
    );
    print!("{}", ops::reference(COMMAND));
}

fn flag_name(p: &Param) -> String {
    if p.positional {
        p.flag.to_owned()
    } else {
        format!("--{}", p.flag)
    }
}

fn read_stdin() -> Result<String, String> {
    let mut s = String::new();
    io::stdin()
        .read_to_string(&mut s)
        .map_err(|e| format!("標準入力の読み込みに失敗しました：{e}"))?;
    Ok(s)
}

fn put(m: &mut Map<String, Value>, p: &Param, v: &str) -> Result<(), String> {
    let v = match p.kind {
        Kind::Text if v == "-" => json!(read_stdin()?),
        Kind::Str | Kind::Text => json!(v),
        Kind::Int => json!(
            v.parse::<u64>()
                .map_err(|_| format!("{} には数値を指定してください（指定：{v}）", flag_name(p)))?
        ),
        Kind::Bool => json!(v != "false"),
        Kind::Json => serde_json::from_str(v)
            .map_err(|e| format!("{} には JSON を指定してください（{e}）", flag_name(p)))?,
        Kind::List => {
            let list = m.entry(p.name).or_insert_with(|| json!([]));
            if let Value::Array(a) = list {
                a.push(json!(v));
            }
            return Ok(());
        }
    };
    m.insert(p.name.to_owned(), v);
    Ok(())
}

fn parse(op: &Op, rest: &[&str]) -> Result<Map<String, Value>, String> {
    let mut m = Map::new();
    let positional: Vec<&Param> = op.params.iter().filter(|p| p.positional).collect();
    let mut at = 0;
    let mut i = 0;
    while i < rest.len() {
        let a = rest[i];
        if let Some(flag) = a.strip_prefix("--").filter(|f| !f.is_empty()) {
            let (flag, inline) = match flag.split_once('=') {
                Some((f, v)) => (f, Some(v)),
                None => (flag, None),
            };
            let p = op
                .params
                .iter()
                .find(|p| !p.positional && p.flag == flag)
                .ok_or_else(|| format!("オプション「--{flag}」は存在しません"))?;
            if p.kind == Kind::Bool {
                put(&mut m, p, inline.unwrap_or("true"))?;
            } else {
                let v = match inline {
                    Some(v) => v,
                    None => {
                        i += 1;
                        rest.get(i)
                            .copied()
                            .ok_or_else(|| format!("--{flag} に値を指定してください"))?
                    }
                };
                put(&mut m, p, v)?;
            }
        } else {
            let p = positional
                .get(at)
                .ok_or_else(|| format!("引数「{a}」は使用できません"))?;
            put(&mut m, p, a)?;
            if p.kind != Kind::List {
                at += 1;
            }
        }
        i += 1;
    }
    for p in op.params.iter().filter(|p| p.required) {
        if m.contains_key(p.name) {
            continue;
        }
        let name = if p.positional {
            format!("<{}>", p.flag)
        } else {
            format!("--{}", p.flag)
        };
        return Err(format!("{name} を指定してください"));
    }
    // コアは別のプロセスで動いているので、相対パスはここで絶対パスにする
    if let Some(Value::Array(paths)) = m.get_mut("paths") {
        for v in paths.iter_mut() {
            if let Some(s) = v.as_str()
                && let Ok(abs) = std::path::absolute(s)
            {
                *v = json!(abs);
            }
        }
    }
    if op.method == "items.export"
        && let Some(v) = m.get_mut("to")
        && let Some(abs) = v.as_str().and_then(|s| std::path::absolute(s).ok())
    {
        *v = json!(abs);
    }
    Ok(m)
}

/// どの位置にも書ける --library を抜き出す。
fn take_library(args: Vec<&str>) -> Result<(Vec<&str>, Option<&str>), String> {
    let mut rest = Vec::new();
    let mut library = None;
    let mut it = args.into_iter();
    while let Some(a) = it.next() {
        if a == "--library" {
            library = Some(it.next().ok_or("--library に値を指定してください")?);
        } else if let Some(v) = a.strip_prefix("--library=") {
            library = Some(v);
        } else {
            rest.push(a);
        }
    }
    Ok((rest, library))
}

/// CLI のコマンドが使う権限。hello では、これだけを求める。
fn cli_permissions() -> Vec<String> {
    let used: Vec<String> = OPS
        .iter()
        .filter(|o| !o.cli.is_empty())
        .map(|o| o.permission.to_owned())
        .collect();
    known_permissions(&used)
}

/// --library の値を、hello が返した使えるライブラリの ID か名前から探す。
fn resolve(greeting: &Value, want: &str) -> Result<String, String> {
    let list = greeting
        .get("libraries")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    if list.iter().any(|l| str_of(l, "id") == want) {
        return Ok(want.to_owned());
    }
    let named: Vec<&str> = list
        .iter()
        .filter(|l| str_of(l, "name") == want)
        .map(|l| str_of(l, "id"))
        .collect();
    match named.as_slice() {
        [id] => Ok((*id).to_owned()),
        [] => Err(format!(
            "ライブラリ「{want}」が見つからないか、CLI での使用が許可されていません"
        )),
        _ => Err(format!(
            "--library には ID を指定してください（「{want}」という名前のライブラリが複数存在します）"
        )),
    }
}

fn call(op: &Op, mut params: Map<String, Value>, library: Option<&str>) -> Result<Value, String> {
    let client = connect(|_| {}).map_err(|e| e.message)?;
    // window.show は hello の前でも受け付けるので、名乗らずに送る
    if op.method != WINDOW_SHOW {
        let mut hello = json!({
            "client": ClientKind::Cli,
            "protocol": protocol_text(),
            "permissions": cli_permissions(),
            "paths": true,
        });
        if let Some(l) = library {
            hello["libraries"] = json!([l]);
        }
        let greeting =
            greet(&client, hello, "CLI のプロトコルバージョン").map_err(|e| e.message)?;
        if let Some(l) = library {
            params.insert("library".into(), json!(resolve(&greeting, l)?));
        }
        let granted = greeting.get("permissions").and_then(Value::as_array);
        let missing: Vec<&str> = op
            .params
            .iter()
            .filter(|p| !p.permission.is_empty() && params.contains_key(p.name))
            .map(|p| p.permission)
            .filter(|need| !granted.is_some_and(|g| g.iter().any(|x| x == need)))
            .collect();
        if !missing.is_empty() {
            client
                .call("permissions.request", json!({ "permissions": missing }))
                .map_err(|e| e.message)?;
        }
    }
    client
        .call(op.method, Value::Object(params))
        .map_err(|e| e.message)
}

fn run(args: &[String]) -> ExitCode {
    let as_json = args.iter().any(|a| a == "--json");
    let args: Vec<&str> = args
        .iter()
        .map(String::as_str)
        .filter(|a| *a != "--json")
        .collect();
    let (args, library) = match take_library(args) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("{e}");
            return ExitCode::from(2);
        }
    };
    let op = OPS
        .iter()
        .filter(|o| {
            !o.cli.is_empty()
                && args.len() >= o.cli.len()
                && o.cli.iter().zip(&args).all(|(a, b)| a == b)
        })
        .max_by_key(|o| o.cli.len());
    let Some(op) = op else {
        eprintln!(
            "コマンド「{}」は存在しません。{COMMAND} help でコマンドの一覧を表示します",
            args.join(" ")
        );
        return ExitCode::from(2);
    };
    let rest = &args[op.cli.len()..];
    if rest.iter().any(|a| *a == "--help" || *a == "-h") {
        help(&op.cli.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>());
        return ExitCode::SUCCESS;
    }
    let library = library.filter(|_| op.reach == Reach::Library);
    let params = if op.reach == Reach::Library && library.is_none() {
        Err("--library を指定してください".to_owned())
    } else {
        parse(op, rest)
    };
    let params = match params {
        Ok(p) => p,
        Err(e) => {
            eprintln!("{e}\n使い方: {}", ops::usage(COMMAND, op));
            return ExitCode::from(2);
        }
    };
    let sent = Value::Object(params.clone());
    match call(op, params, library) {
        Ok(v) if as_json => {
            println!("{}", serde_json::to_string_pretty(&v).unwrap_or_default());
            ExitCode::SUCCESS
        }
        Ok(v) => {
            show(op, &sent, &v);
            ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn strs(v: &Value, key: &str) -> Vec<String> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn is_true(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool) == Some(true)
}

/// 「  [秘匿・使用中]」のような札。なければ空。
fn marks(list: &[&str]) -> String {
    if list.is_empty() {
        String::new()
    } else {
        format!("  [{}]", list.join("・"))
    }
}

fn file_name(it: &Value) -> String {
    let (name, ext) = (str_of(it, "name"), str_of(it, "ext"));
    if is_note(it) || ext.is_empty() || is_folder_item(it) {
        name.to_owned()
    } else {
        format!("{name}.{ext}")
    }
}

fn is_note(it: &Value) -> bool {
    is_true(it, "note")
}

/// フォルダの素材は ext が種類（<プラグイン ID>/<名前>）。
fn is_folder_item(it: &Value) -> bool {
    str_of(it, "ext").contains('/')
}

/// 項目の入っているフォルダの ID。
fn place(it: &Value) -> String {
    str_of(it, "folder").to_owned()
}

fn folder_line(f: &Value) -> String {
    let kind = f
        .get("type")
        .and_then(Value::as_str)
        .map_or_else(String::new, |t| format!("  [{t}]"));
    format!("{}  {}{kind}", str_of(f, "id"), str_of(f, "name"))
}

fn item_line(it: &Value) -> String {
    let mut s = format!("{}  {}", str_of(it, "id"), file_name(it));
    let at = place(it);
    if !at.is_empty() {
        s.push_str(&format!("  [{at}]"));
    }
    let tags = strs(it, "tags");
    if !tags.is_empty() {
        s.push_str("  ");
        s.push_str(
            &tags
                .iter()
                .map(|t| format!("#{t}"))
                .collect::<Vec<_>>()
                .join(" "),
        );
    }
    s
}

/// trash.list の 1 件。日時は「2026-12-13T09:30:00Z」で届くので、ほかの日時と同じ形にする。
fn trashed_line(t: &Value) -> String {
    let at = str_of(t, "at");
    let at = match (at.get(..10), at.get(11..16)) {
        (Some(day), Some(time)) if at.ends_with('Z') => format!("{day} {time} UTC"),
        _ => at.to_owned(),
    };
    let kind = if is_true(t, "folder") {
        "  [フォルダ]"
    } else {
        ""
    };
    format!("{}  {}{kind}  {at}", str_of(t, "id"), file_name(t))
}

/// ミリ秒を UTC の日時にする。
fn utc(ms: f64) -> String {
    let ((y, m, d), rem) = patchouli_proto::time::split((ms / 1000.0).floor() as i64);
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02} UTC",
        rem / 3600,
        rem % 3600 / 60
    )
}

fn show_item(it: &Value) {
    let rows = [
        ("ID", str_of(it, "id").to_owned()),
        ("名前", file_name(it)),
        (
            "種類",
            if is_note(it) {
                "ノート".into()
            } else if is_folder_item(it) {
                format!("フォルダの素材（{}）", str_of(it, "ext"))
            } else {
                "素材".into()
            },
        ),
        ("フォルダ", place(it)),
        ("タグ", strs(it, "tags").join(", ")),
        ("別名", strs(it, "aliases").join(", ")),
        ("メモ", str_of(it, "memo").to_owned()),
        ("URL", str_of(it, "url").to_owned()),
        ("ファイル", str_of(it, "filePath").to_owned()),
        (
            "サイズ",
            match (it.get("width"), it.get("height")) {
                (Some(w), Some(h)) => format!("{w} × {h}"),
                _ => String::new(),
            },
        ),
        (
            "更新日時",
            it.get("mtime")
                .and_then(Value::as_f64)
                .map(utc)
                .unwrap_or_default(),
        ),
    ];
    for (k, v) in rows {
        if !v.is_empty() {
            println!("{k}: {v}");
        }
    }
}

/// p は送った引数。結果に載らない件数や名前はここから出す。
fn show(op: &Op, p: &Value, v: &Value) {
    let ids = strs(p, "ids").len();
    match (op.method, v) {
        ("items.delete", _) => println!("{ids} 件を削除済みに移しました"),
        ("trash.list", Value::Array(a)) if a.is_empty() && !str_of(p, "query").is_empty() => {
            println!("一致する項目がありません");
        }
        ("trash.list", Value::Array(a)) if a.is_empty() => println!("削除済みの項目はありません"),
        ("trash.list", Value::Array(a)) => {
            for t in a {
                println!("{}", trashed_line(t));
            }
        }
        ("trash.restore", Value::Array(a)) => {
            for it in a {
                println!("{}", item_line(it));
            }
            println!("{ids} 件を元に戻しました");
        }
        ("trash.purge", _) if p.get("ids").is_some() => println!("{ids} 件を完全に削除しました"),
        ("trash.purge", _) => println!("削除済みの項目をすべて完全に削除しました"),
        ("folders.rename", _) => {
            println!("フォルダの名前を「{}」に変更しました", str_of(v, "name"));
        }
        ("folders.move", _) => println!("フォルダを移動しました"),
        ("folders.delete", _) if str_of(p, "contents") == "keep" => {
            println!("フォルダを削除済みに移し、中の項目を 1 つ上のフォルダに移しました");
        }
        ("folders.delete", _) => println!("フォルダを中身ごと削除済みに移しました"),
        ("tags.rename", _) => {
            let n = v.get("items").and_then(Value::as_u64).unwrap_or(0);
            let (from, to) = (str_of(p, "from"), str_of(p, "to"));
            println!("タグ「{from}」を「{to}」に変更しました（{n} 件）");
        }
        ("items.export", _) => println!("{ids} 件を書き出しました：{}", str_of(p, "to")),
        (_, Value::Null) => {}
        (_, Value::String(s)) => {
            print!("{s}");
            if !s.ends_with('\n') {
                println!();
            }
        }
        ("items.list", _) => {
            let items = v
                .get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for it in &items {
                println!("{}", item_line(it));
            }
            let total = v.get("total").and_then(Value::as_u64).unwrap_or(0);
            println!("{total} 件中 {} 件を表示", items.len());
        }
        ("items.import", _) if v.get("canceled") == Some(&Value::Bool(true)) => {
            println!("取り込みを中止しました");
        }
        ("items.import", _) => {
            for it in v
                .get("items")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                println!("{}", item_line(it));
            }
            let n = v.get("items").and_then(Value::as_array).map_or(0, Vec::len);
            let skipped = v.get("skipped").and_then(Value::as_u64).unwrap_or(0);
            let failed = strs(v, "failed");
            println!("{n} 件を取り込みました");
            if skipped > 0 {
                println!("{skipped} 件はライブラリ内のファイルなどのためスキップしました");
            }
            for f in failed {
                eprintln!("取り込みに失敗しました：{f}");
            }
        }
        ("search.content", Value::Array(a)) => {
            for it in a {
                let score = it.get("score").and_then(Value::as_f64).unwrap_or(0.0);
                println!("{:.3}  {}", score, item_line(it));
            }
        }
        ("tags.list", Value::Array(a)) => {
            for t in a {
                println!(
                    "{}  {}",
                    str_of(t, "tag"),
                    t.get("count").and_then(Value::as_u64).unwrap_or(0)
                );
            }
        }
        ("folders.list", _) => {
            let folders = v
                .get("folders")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            fn walk(all: &[Value], parent: Option<&str>, depth: usize) {
                for f in all
                    .iter()
                    .filter(|f| f.get("parent").and_then(Value::as_str) == parent)
                {
                    println!("{}{}", "  ".repeat(depth), folder_line(f));
                    walk(all, Some(str_of(f, "id")), depth + 1);
                }
            }
            walk(&folders, None, 0);
        }
        ("folders.create", _) => println!("{}", folder_line(v)),
        ("libraries.list", Value::Array(a)) => {
            for l in a {
                let list: Vec<&str> = [
                    ("secret", "秘匿"),
                    ("open", "使用中"),
                    ("locked", "ロック中"),
                ]
                .into_iter()
                .filter(|(k, _)| is_true(l, k))
                .map(|(_, label)| label)
                .collect();
                println!("{}  {}{}", str_of(l, "id"), str_of(l, "name"), marks(&list));
            }
        }
        ("library.info", _) => {
            println!("ID: {}", str_of(v, "id"));
            let secret: &[&str] = if is_true(v, "secret") {
                &["秘匿"]
            } else {
                &[]
            };
            println!("ライブラリ: {}{}", str_of(v, "name"), marks(secret));
            // 秘匿ライブラリは場所を返さない
            let root = str_of(v, "rootPath");
            if !root.is_empty() {
                println!("場所: {root}");
            }
            for (k, label) in [
                ("assets", "素材"),
                ("notes", "ノート"),
                ("folders", "フォルダ"),
                ("tags", "タグ"),
            ] {
                println!(
                    "{label}: {} 件",
                    v.get(k).and_then(Value::as_u64).unwrap_or(0)
                );
            }
        }
        (_, Value::Object(o)) if o.contains_key("id") && o.contains_key("note") => show_item(v),
        (_, Value::Array(a))
            if !a.is_empty()
                && a.iter()
                    .all(|it| it.get("id").is_some() && it.get("note").is_some()) =>
        {
            for it in a {
                println!("{}", item_line(it));
            }
        }
        _ => println!("{}", serde_json::to_string_pretty(v).unwrap_or_default()),
    }
}

fn read_frame(input: &mut impl Read) -> io::Result<Option<Vec<u8>>> {
    let mut len = [0u8; 4];
    match input.read_exact(&mut len) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let mut buf = vec![0; u32::from_ne_bytes(len) as usize];
    input.read_exact(&mut buf)?;
    Ok(Some(buf))
}

fn write_frame(out: &mut impl Write, v: &Value) -> io::Result<()> {
    let mut bytes = v.to_string().into_bytes();
    if bytes.len() > NATIVE_LIMIT {
        let e = RpcError::new(
            code::FAILED,
            "応答が 1 MB を超えたため送信できません。limit を小さくしてください。",
        );
        bytes = json!({ "jsonrpc": "2.0", "id": v.get("id"), "error": e })
            .to_string()
            .into_bytes();
    }
    out.write_all(&(bytes.len() as u32).to_ne_bytes())?;
    out.write_all(&bytes)?;
    out.flush()
}

/// ブラウザへ 1 件送る。応答と知らせを別のスレッドから送るので、1 件ずつまとめて書く。
fn to_browser(v: &Value) -> io::Result<()> {
    write_frame(&mut io::stdout().lock(), v)
}

fn reply(id: Value, r: Result<Value, RpcError>) -> Value {
    match r {
        Ok(v) => json!({ "jsonrpc": "2.0", "id": id, "result": v }),
        Err(e) => json!({ "jsonrpc": "2.0", "id": id, "error": e }),
    }
}

/// 拡張機能のためのコアとの接続。切れていれば、次の要求でつなぎ直して名乗り直し、購読し直す。
/// 古い接続は読むスレッドが持ち続けるので、生きているあいだは同じ接続で名乗り直す。
#[derive(Default)]
struct Link {
    client: Option<Client>,
    greeted: bool,
    subs: Vec<String>,
}

impl Link {
    fn client(&mut self) -> Result<Client, RpcError> {
        if let Some(c) = self.client.as_ref().filter(|c| !c.is_closed()) {
            return Ok(c.clone());
        }
        self.greeted = false;
        let c = connect(|e| {
            let _ = to_browser(&json!({ "jsonrpc": "2.0", "method": EVENT_METHOD, "params": e }));
        })?;
        self.client = Some(c.clone());
        Ok(c)
    }

    fn greet(&mut self, hello: &Value) -> Result<Value, RpcError> {
        let c = self.client()?;
        let r = greet(&c, hello.clone(), "拡張機能のプロトコルバージョン").and_then(|v| {
            if !self.subs.is_empty() {
                c.call(SUBSCRIBE, json!({ "events": self.subs }))?;
            }
            Ok(v)
        });
        self.greeted = r.is_ok();
        r
    }

    fn remember_subs(&mut self, params: &Value) {
        let events = params.get("events").and_then(Value::as_array);
        for e in events.into_iter().flatten().filter_map(Value::as_str) {
            if !self.subs.iter().any(|s| s == e) {
                self.subs.push(e.to_owned());
            }
        }
    }

    /// 名乗り終えた接続。まだなら、拡張機能が最後に送った hello で名乗る。
    fn ready(&mut self, hello: &Value) -> Result<Client, RpcError> {
        let c = self.client()?;
        if !self.greeted {
            self.greet(hello)?;
        }
        Ok(c)
    }
}

/// ブラウザの拡張機能と、コアのあいだを取り持つ。拡張機能は最初に hello で名前と権限を名乗れる。
/// firefox は Firefox の起動の引数の形で起動されたか。
fn native(extension: &str, firefox: bool) -> ExitCode {
    let mut input = io::stdin().lock();
    let mut link = Link::default();
    let browser = browser::detect(firefox);
    let mut hello = json!({
        "client": ClientKind::Extension,
        "extension": extension,
        "browser": browser,
        "protocol": protocol_text(),
    });
    while let Ok(Some(msg)) = read_frame(&mut input) {
        let req: Value = match serde_json::from_slice(&msg) {
            Ok(v) => v,
            Err(e) => {
                let e = RpcError::new(
                    code::PARSE_ERROR,
                    format!("JSON の読み込みに失敗しました：{e}"),
                );
                let _ = to_browser(&reply(Value::Null, Err(e)));
                continue;
            }
        };
        let Some(id) = req.get("id").cloned() else {
            continue;
        };
        let method = req
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
        if method == HELLO {
            if let Value::Object(p) = params {
                for (k, v) in p {
                    hello[k.as_str()] = v;
                }
            }
            // 名乗る種類・拡張機能の ID・ブラウザは、ブラウザが渡したものとホストが調べたものに限る
            hello["client"] = json!(ClientKind::Extension);
            hello["extension"] = json!(extension);
            hello["browser"] = json!(browser);
            if to_browser(&reply(id, link.greet(&hello))).is_err() {
                break;
            }
            continue;
        }
        if method == SUBSCRIBE {
            link.remember_subs(&params);
        }
        // 接続を断られていても許可を変えに行けるよう、window.show は名乗らずに送る
        let client = if method == WINDOW_SHOW {
            link.client()
        } else {
            link.ready(&hello)
        };
        let client = match client {
            Ok(c) => c,
            Err(e) => {
                if to_browser(&reply(id, Err(e))).is_err() {
                    break;
                }
                continue;
            }
        };
        std::thread::spawn(move || {
            let _ = to_browser(&reply(id, client.call(&method, params)));
        });
    }
    ExitCode::SUCCESS
}
