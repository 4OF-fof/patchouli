# WASM

WASM は WIT（SDK の `wit/plugin.wit`）のコンポーネントであり、`wasm32-wasip2` ターゲットでビルドする。読み取れるのはアプリから渡されたファイルのみで、ネットワーク通信は `host::fetch` により `plugin.json` の `fetch` に指定したホストへのみ行える。`commands` で実行する外部コマンドは WASM サンドボックスの外で、アプリ本体と同じ権限で動作する。

## world の定義方法

受け持つロールの world を `include` でまとめた world を定義し、ロールごとに `Guest` トレイトを実装する。アプリは読み込み時に WASM の export を調べて受け持つ機能を判定する。

```rust
wit_bindgen::generate!({
    inline: "
        package local:csv;

        world csv {
            include patchouli:plugin/thumbnail-role@0.18.0;
            include patchouli:plugin/call-role@0.18.0;
        }
    ",
    path: "patchouli/wit",
    world: "local:csv/csv",
    generate_all,
});

use exports::patchouli::plugin as role;

struct Csv;

impl role::thumbnail::Guest for Csv { /* ... */ }
impl role::call::Guest for Csv { /* ... */ }

export!(Csv);
```

- `@0.18.0` は `wit/plugin.wit` のバージョンと合わせる。アプリは同じマイナーバージョン（`1.0` 以降は同じメジャーバージョン）で、アプリのバージョン以下のプラグインを読み込む
- 必須の依存クレートは `wit-bindgen` のみ。`Cargo.toml` は次のように書く

```toml
[package]
name = "csv"
version = "0.1.0"
edition = "2024"
publish = false

[dependencies]
wit-bindgen = "0.63"

[lib]
crate-type = ["cdylib"]
```

## ロール一覧

| world                 | `types`  | 実装する関数                                        | 呼び出しタイミング                                                       | 制限時間 | メモリ |
| --------------------- | -------- | --------------------------------------------------- | ------------------------------------------------------------------------ | -------- | ------ |
| `thumbnail-role`      | `format` | `thumbnail(format, f, edge)`                        | サムネイル生成時                                                         | 10 秒    | 1 GiB  |
| `view-role`           | `format` | `decode(format, f)`                                 | 詳細表示を開いたとき（スクリプトの `mount` がないか `false` を返したとき） | 30 秒    | 2 GiB  |
| `details-role`        | `format` | `details(format, f)`                                | ファイルの詳細欄を開いたとき                                             | 30 秒    | 1 GiB  |
| `excerpt-role`        | `format` | `excerpt(format, f, budget)`                        | AI 機能でファイル内容を解析するとき                                      | 120 秒   | 1 GiB  |
| `waveform-role`       | `format` | `waveform(format, f, count)`                        | 音声の波形を作成するとき                                                 | 設定の「波形の作成時間の上限」（既定は 60 秒） | 1 GiB  |
| `archive-role`        | `format` | `entries(format, f)`・`extract(format, f, outputs)` | アーカイブを開いたとき・内容のファイルを表示するとき                     | 600 秒   | 2 GiB  |
| `call-role`           | `format`・`page` | `call(method, args, targets)`               | スクリプトの `api.call` 呼び出し時（素材の画面・画面・詳細欄の節）       | 30 秒    | 1 GiB  |
| `link-thumbnail-role` | `link`   | `thumbnail(url, edge)`                              | URL のサムネイル生成時                                                   | 10 秒    | 1 GiB  |
| `link-details-role`   | `link`   | `details(url)`                                      | URL の詳細欄を開いたとき                                                 | 30 秒    | 1 GiB  |
| `link-excerpt-role`   | `link`   | `excerpt(url, budget)`                              | AI 機能で URL の内容を解析するとき                                       | 120 秒   | 1 GiB  |
| `code-role`           | `note`   | `render(lang, source)`                              | ノートのコードブロック描画時・スクリプトの `api.wasm()`                  | 10 秒    | 1 GiB  |
| `menu-role`           | `action` | `menu(targets)`・`run-menu(targets, id)`            | 右クリックメニューを開いたとき・項目の選択時                             | 30 秒    | 1 GiB  |
| `hook-role`           | `action` | `hook(event, target)`                               | `on` に指定したイベントが発生したとき                                    | 60 秒    | 1 GiB  |
| `job-role`            | `page`   | `run(name, args)`                                   | スクリプトの `api.jobs.start` で待ち行列に入れた job の実行時            | 600 秒   | 1 GiB  |
| `inspect-role`        | `inspect` | `inspect(format, f, name, tags)`                   | 解析結果がない素材を裏で解析するとき・詳細欄を開いたとき                 | 30 秒    | 1 GiB  |

- `folder` のフォルダの素材は、`format` と同じロール（`thumbnail`・`view`・`details`・`excerpt`・`waveform`・`archive`・`call`）で受け持つ。`format` には種類（`<プラグイン ID>/<名前>`）が渡る
- 制限時間を超えると実行は強制終了される。外部コマンド・`host::fetch`・`socket`・`task::sleep`・`search` と、`image-thumbnail`・`media-info`・`video-frame`・`decode-audio` の待機時間は制限時間に含まれない。`extract` の `host::write` で受け手を待つ時間と、job の中の `items::import`・`notes::create` の時間も含まれない
- 設定の「波形の作成時間の上限」を 0 にすると、`waveform` の制限時間はなくなる
- メモリは線形メモリ 1 つの上限で、超えて確保しようとすると実行が止まる
- WASM が返すデータ（サムネイル・`decode`・`excerpt`・`call`・`render`・`waveform`・`entries`・job の結果・`inspect` など）は最大 256 MB

### thumbnail

`thumbnail-result` を返す。サムネイルを作らない場合は `none` を返す。

| キー    | 内容                                                                                                                       |
| ------- | -------------------------------------------------------------------------------------------------------------------------- |
| `image` | アプリが読める形式（PNG・JPEG・WebP・GIF・BMP）の画像。縮小はアプリが行う。作れない場合は `none`                           |
| `size`  | 素材そのもののピクセルサイズ。不明なら `none`（`image` の縦横比を使う）                                                    |
| `fit`   | サムネイルの表示方法。`center`（中央で切り抜き）・`top`（上端基準で切り抜き）・`contain`（全体表示）                       |
| `media` | アプリ本体の標準プレーヤーで表示する種別。`image`・`video`・`audio` のいずれか。`image` がなくても返せる                   |

`media` を返した形式は詳細表示とノートへの埋め込みをアプリ本体が表示する。ホバー時は `video` を消音で再生し、`audio` を音声付きで再生する。スクリプトの `mount`・`hover`・`embed` がある場合はそちらが優先される。

### decode

詳細表示用の PNG データを素材そのもののサイズで返す。アプリが読めない画像形式に使う。

### details

`detail { label, value }` の配列を返す。ファイルの詳細欄に表示される。

### excerpt

`excerpt-budget` の上限内で `excerpt-part` の配列を返す。区間の分割方法はプラグイン側で決める。空配列を返した場合はアプリ本体がサムネイル画像を使用する。

| `excerpt-budget` | 内容                         |
| ---------------- | ---------------------------- |
| `max-image-parts` | 画像の区間の数              |
| `max-audio-parts` | 音声の区間の数              |
| `max-text-parts`  | 文章の区間の数              |
| `max-images`      | 1 つの区間に入れる画像の数  |
| `edge`            | 画像の長辺（px）            |
| `max-audio-secs`  | 1 つの区間の音声の長さ（秒）|

| `excerpt-media` | 内容                                                         |
| --------------- | ------------------------------------------------------------ |
| `images`        | PNG または JPEG。複数ある場合はまとめて 1 つの区間として扱う |
| `audio`         | WAV                                                          |
| `text`          | テキスト                                                     |

`start` と `end` は区間の開始・終了秒数であり、ファイル全体を表す場合は `none` とする。

### waveform

全体を `count` 個の区間に分け、区間ごとの音の大きさ（0〜1）を順に返す。描画はアプリが行う。

### entries と extract

`entries` は `archive-entry { path, size, encrypted }` の配列を返す。`path` は `/` 区切りの相対パスで、`.gz` のように中身が 1 つだけの圧縮ファイルでは空文字列にする。`size` は展開後のバイト数、`encrypted` はパスワード付きのファイルで `true` にする。フォルダは `path` からアプリが作る。結果はアプリ側でキャッシュされる。

`extract` には取り出すファイルの `archive-output { path, file }` の配列が渡される。`path` が一致するファイルの内容を先頭から順に `host::write(file, data)` で書き込む。書き込む順序はプラグインが決め、1 つ書き終えてから次のファイルに移る。

- `entries` で返した `size` を超える書き込みはエラーになる
- `size` まで書き込まずに終了した場合もエラーになる

### link-thumbnail・link-details・link-excerpt

`format` の `thumbnail`・`details`・`excerpt` と同じものを、ファイルの代わりに URL から作る。URL の取得には `host::fetch` を使う。

### render

`lang` はコードブロックの言語名（小文字）、`source` は囲みの ```` ``` ```` の行を除いた中身であり、内容が変わるたびに呼ばれる。`code-image` を返し、本文の幅を超える場合は縮小表示される。`Err` を返した場合はコードブロックの下にエラーメッセージが表示される。

| `code-image` | 内容                                                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `svg`        | SVG 文字列。`script`・アニメーション・イベント属性・外部参照はサニタイズされ、Shadow DOM 内に描画される。[script.md](script.md#スタイルと-ui-要素) の表の CSS 変数を使用可能 |
| `png`        | PNG バイト列                                                                                                                                             |

### menu と run-menu

`menu` はメニュー項目（`menu-item { id, label, icon }`）の配列を返す。`icon` は `plugin.json` の `icons` の名前か、アプリ本体のアイコン名（`sparkles`・`rename`・`image` など）で、省略時や、どちらにもない名前はプラグイン自体のアイコン（`plugin.json` の `icon`）になる。`targets` には選択中の全項目が `target { format, file }` で渡されるため、件数に応じて単一選択時のみの項目などを出し分けられる。`format` は拡張子で、ノートなら `md`、フォルダの素材なら種類（`<プラグイン ID>/<名前>`）。項目が選択されると、同じ `targets` と選択された項目の `id` が `run-menu` に渡される。

| `menu-output`              | 表示方法                                                                       |
| -------------------------- | ------------------------------------------------------------------------------ |
| `none`                     | 何も表示しない                                                                 |
| `toast({ text, level })`   | トースト通知を表示する。`level` が `info`・`success` なら 4 秒後に自動で閉じ、`warning`・`error` は閉じるボタンを押すまで表示される |
| `overlay({ title, rows })` | ラベルと値の一覧をダイアログで表示する。各行の値をコピーできる。`title` は省略できる |
| `screen({ id, state })`    | スクリプトの `screens` の画面をタブで開き、`targets` を渡す。`state` は JSON の文字列で、画面の `api.entry()` の `state` に渡す |

### hook

`event`（`hook-event`）は `added`・`changed`・`edited` のいずれかで、`plugin.json` の `action` の `on` に対応する。`target` は 1 件ずつバックグラウンドで渡される。

- `Err` を返した場合はエラー通知が表示される
- 同じ形式に対応するフックが複数ある場合は、前のフックによる変更後の内容が次のフックに渡される
- フック内で行われた変更に対してはフックは再実行されない

### call

スクリプトの `api.call(method, args)` から呼ばれる。`method` と `args` の仕様はプラグインごとに定義する。スクリプトは `args` を JSON 文字列に変換して渡し、戻り値の文字列を JSON としてパースする。

- `targets` には、素材の画面（`format`）のスクリプトからは開いている素材が、画面・詳細欄の節（`page`）のスクリプトからは `api.call(method, args, { items })` の `items` の項目が `target { format, file }` で渡される。中身を読む権限と `items::get` は job の `items` と同じ
- 使える権限は呼んだスクリプトの機能で決まる。素材の画面からは `format`、画面・詳細欄の節からは `page` の `permissions`。作る・書き換える・外に出す操作は使えない

### job

`job` の `run` はスクリプトの `api.jobs.start(name, args, place, { lane, items })` で待ち行列に入れた job を実行する。job はプラグインの列ごとに 1 つずつ順に裏で動き、列どうしは同時に動く。`lane` を省略した job は既定の列に入る。`run` には列の名前は渡されない。

- `items` に渡した項目の ID は `task::targets` が `target { format, file }` の配列で返す。中身を `host::read` などで読むには、素材は `read.asset`、ノートは `read.note` の権限が要る。`items::get` も使える

- 列どうしは同時に動くため、別の列の job と `host::set-data` のデータ・`commands::spawn` で起動したコマンドを共有する。同じキーのデータを列をまたいで読み書きする場合や、別の列が使っているコマンドを止める場合は、プラグインの側で順序に注意する
- 返した文はスクリプトの `api.jobs.list()` の `result` で受け取れる。`Err` を返した場合はエラー通知が表示される
- `task::progress` で渡した `text` と `value` はサイドバーの列ごとの行に表示され、`data`（JSON の文字列、8 MB まで）はスクリプトの `api.jobs` の `data` に値として渡される。`data` が `none` の場合は前に渡したものが残り、job が終わると消える。JSON として読めないものや 8 MB を超えるものは渡されない
- `task::temp-dir` はその job 専用の一時フォルダの絶対パスを返し、なければ作る。job が終わると中身ごと削除される
- サイドバーかスクリプトから中止されると `task::stopping` が `true` を返し、`task::sleep`・`host::fetch`・`socket` の `receive` は待機を切り上げて戻る。中止されてから 10 秒以内に戻らない場合は強制終了する
- job の中の `items::import` と `notes::create` は呼び出した時点でライブラリに追加する。置き場は `api.jobs.start` の `place`。`items::rename`・`set-tags`・`replace` と `notes::write` は使えない
- プラグインの再読み込みとアプリの終了で、すべての列の待っている job と動いている job は中止される

### inspect

`name` は拡張子を除いた素材の名前、`tags` は素材のタグ。`inspection` を返す。節を出さない場合は `none` を返す。結果はライブラリのキャッシュに保存され、ファイルの更新日時・名前・タグ・プラグインのバージョン・`plugin.wasm` のいずれかが変わったときに再び呼ばれる。

| キー   | 内容                                                                                       |
| ------ | ------------------------------------------------------------------------------------------ |
| `rows` | 詳細欄の節に表示する `detail { label, value }` の配列。スクリプトが `inspect` を書き出していればスクリプトが描画する |
| `data` | スクリプトの `inspect` に渡す文字列。形式はプラグインが決める                              |
| `text` | 検索で照合する文                                                                           |

## ホスト関数

`file` ハンドルはその呼び出し内でのみ有効。フォルダの素材は `folder` が `true` の `file` で渡され、`size` は中のファイルの合計になる。

| interface  | 関数                                                                                       | 必要な設定                                       |
| ---------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| `host`     | `read(f, offset, len)`：ファイル内容の読み取り（1 回につき最大 16 MB）。フォルダの素材には使えない | ノートは `read.note`、素材は `read.asset`        |
| `host`     | `entries(f)`・`open-entry(f, path)`：フォルダの素材の中のファイルの `folder-entry { path, size, mtime }` の一覧と、`read` で読むための中のファイルの `file`。`path` は `/` 区切り | `read` と同じ                                    |
| `host`     | `image-size(f)`・`image-thumbnail(f, edge)`：アプリが読める画像のサイズ取得と縮小 PNG 生成。サイズは写真の向き（EXIF）を反映し、読めなければ `none` | `read` と同じ                                    |
| `host`     | `media-info(f)`：動画・音声の長さと映像のサイズ、音声の有無                                | `read` と同じ                                    |
| `host`     | `video-frame(f, at, edge)`：動画の `at` 秒のフレームの縮小 PNG。`edge` は 1 以上           | `read` と同じ                                    |
| `host`     | `decode-audio(f, start, end, sample-rate)`：音声を指定の周波数のモノラル（-1〜1）にデコード。1 回に 6400 万サンプルまでで、長いものは範囲に分けて読む | `read` と同じ                                    |
| `host`     | `write(f, data)`：`extract` の `outputs` への書き込み                                      |                                                  |
| `host`     | `setting(key)`：プラグイン設定値の取得。変えていなければ既定値、知らない `key` は `none`。`choice` は選んだ `value` を `text` で返す |                                                  |
| `host`     | `get-data(key)`・`set-data(key, value)`：ライブラリごとに保存するデータの取得・更新。`set-data` に `none` を渡すと消す |                                                  |
| `host`     | `fetch(req)`：HTTP リクエスト（`get`・`post`・`put`・`patch`・`delete`）                   | `fetch`。`link`・`action`・`page` の中でのみ使用可能 |
| `host`     | `log(message)`：ログ出力。開発者モードのとき、プラグインの詳細画面の「ログ」に表示される   |                                                  |
| `socket`   | `connect(url, headers)`：WebSocket の接続。返した `connection` の `send(m)`・`receive(timeout-ms)` で送受信する | `fetch`。`link`・`action`・`page` の中でのみ使用可能 |
| `task`     | `progress(value, text, data)`・`stopping()`・`sleep(ms)`・`targets()`・`temp-dir()`：進み具合の通知・中止の確認・待機・job に渡された項目と一時フォルダの取得 | job の中で使用する。job の外では `progress`・`sleep` は何もせずに戻り、`targets` は空を返し、`temp-dir` は `Err` を返す |
| `commands` | `available(name)`・`run(name, args, timeout-ms)`：外部コマンドの確認と実行                 | `dependencies` の `commands`                     |
| `commands` | `spawn(key, name, args, opts)`・`status(key)`・`output(key)`・`stop(key)`・`running()`：外部コマンドの常駐・状態と出力の取得・停止・動いているものの一覧 | `dependencies` の `commands`                     |
| `commands` | `write(key, data)`・`close-stdin(key)`：常駐させたコマンドの標準入力への書き込みと、閉じること | `dependencies` の `commands`                     |
| `commands` | `temp-dir(key)`・`work-dir()`：常駐させるコマンドに渡す一時フォルダと、残しておくファイルの作業フォルダの取得 | `dependencies` の `commands`                     |
| `models`   | `path(name)`・`open(name)`：`plugin.json` の `models` に書いたファイルの場所と、`host::read` で読むための `file` の取得 |                                                  |
| `items`    | `get(f)`：ID・名前・ノートかどうか・フォルダ・タグ・メモと取得元の URL の取得           | `read.metadata`                                  |
| `items`    | `rename(f, name)`・`set-tags(f, tags)`：名前とタグの変更                                   | `write.metadata`                                 |
| `items`    | `import(f, name)`：`files::create` で用意したファイルを素材として追加                      | `create.asset`                                   |
| `items`    | `replace(target, source)`：素材のファイル内容の置き換え                                    | `write.asset`                                    |
| `notes`    | `create(name, body)`：ノートの作成                                                         | `create.note`                                    |
| `notes`    | `write(f, body)`：ノートの本文の書き換え                                                   | `write.note`                                     |
| `search`   | `available()`・`embed(s)`・`content(s, limit)`：文章のベクトル化と内容の近い項目の検索     | `search.similar`                                 |
| `export`   | `clipboard(text)`：クリップボードへのコピー                                                | `export.clipboard`                               |
| `export`   | `file(f)`：`files::create` で用意したファイルのライブラリ外への書き出し                    | `export.file`                                    |
| `files`    | `create(name)`・`write(f, data)`：書き込み用ファイルの作成と書き込み                       | `create.asset`・`write.asset`・`export.file` のいずれか。`action` と job の中でのみ使用可能 |

- `format` と `inspect` は `read.asset` を指定しなくても渡されたファイルを読み取れる
- `host::fetch` は `fetched { status, url, headers, content-type, body }` を返す。`url` はリダイレクト解決後の URL であり、リダイレクト先も `fetch` に指定したホストに制限される。レスポンスボディは最大 16 MB。ステータスコードが 200 以外でも `Ok` として返る。`get` では `body` を送れない。`request` の `timeout-ms` は送信開始から受信完了までの時間の上限（ミリ秒）。省略時は 20 秒で、10 分を超える値は 10 分として扱う。待機中に停止を求められると（job の中止・プラグインの再読み込み・アプリの終了など）応答を待たずに `Err` を返す
- `socket::connect` は `ws`・`wss` の URL を受け付け、接続先は `fetch` に指定したホストに制限される。`Sec-WebSocket-Protocol` 以外のハンドシェイクのヘッダー（`Host`・`Upgrade`・`Sec-WebSocket-*` など）は指定できない。`receive` は `timeout-ms` のあいだに届かなければ `none` を返し、相手が閉じた場合は `Err` を返す。`connection` を破棄すると接続を閉じる
- `commands::run` の引数に `file` を指定すると実ファイルパスに展開されてコマンドに渡される。標準入力は空で、`timeout-ms` 省略時は 30 秒でタイムアウトする。10 分を超える値は 10 分として扱う。標準出力・標準エラー出力はすべて返す
- `commands::spawn` は `name` のコマンドを `key` の名前で常駐させ、終了を待たずに返る。`key` は英小文字・数字・`_`・`-` の 64 文字までで、先頭は英小文字か数字。同じ `key` のコマンドが動いている間は何もしない。プラグインの再読み込み・ライブラリの切り替え・アプリの終了時に、コマンドが起動したプロセスごと停止する。Windows ではアプリが異常終了した場合も停止する。`status` は `none`・`running`・`exited` を返し、`exited` には終了コードと標準出力・標準エラー出力の末尾 64 KB が入る。`output` は動いているあいだも末尾 64 KB を返し、動いているあいだは `code` が `none` になる。起動していないか `stop` で止めた場合は `none` を返す
- `spawn` の `opts` は `spawn-options { env, cwd, stdin }`。`env` はアプリの環境変数に足す環境変数。`cwd` は作業フォルダの絶対パスで、`none` ならその `key` の `temp-dir` で動かす。`stdin` を `true` にすると標準入力を開き、`write` で書き込める。`false` なら標準入力は空になる
- `commands::write` は書き込みを裏で行い、書き終えるのを待たずに返る。`close-stdin` はそれまでに渡したものを書き終えてから標準入力を閉じる
- `commands::temp-dir` は `key` の起動ごとのフォルダの絶対パスを返し、なければ作る。その `key` を `stop` で止めたとき・プラグインの再読み込み・ライブラリの切り替え・アプリの終了と、アプリの起動時に中身ごと削除される
- `commands::work-dir` はプラグインが残しておくファイルを置くフォルダの絶対パスを返し、なければ作る。端末にプラグインごとに 1 つで、ライブラリをまたいで同じフォルダを使う。同じプラグインを入れたライブラリがなくなったときに削除される
- `models::path` は `plugin.json` の `models` に書いたファイルの絶対パスを返す。ダウンロードし終えていないか、`models` にない `name` なら `none` を返す。`models::open` は同じファイルを `host::read` と `commands::run` の引数に渡せる `file` として返す。ダウンロードはスクリプトの `api.models` で行う
- `items`・`notes`・`export` による変更は、`run-menu` または `hook` が `Ok` を返した後にアプリ本体側で反映される。`Err` を返した場合は破棄される。job の中の `items::import` と `notes::create` は呼び出した時点で反映される
- `export` は `run-menu` 内でのみ使用できる。`export::file` は 1 回の `run-menu` につき 1 ファイルのみ書き出せる。保存先はファイル保存ダイアログでユーザーが選択する
- 作成したノートと追加した素材は、`targets` の先頭項目と同じフォルダに配置される。job では `api.jobs.start` に渡した `place` に配置される
- `files::create` で作成したファイルには、`write` でデータを書き込むか、`commands::run` の引数に渡して外部コマンドに出力させる
- `items::replace` は `source` の拡張子に合わせて対象ファイルを置き換え、元のファイルは削除される。名前・タグ・メモは維持される
- `search` は AI 機能が有効かつモデルがインストールされている場合のみ使用できる。`content` は AI 検索と同じインデックスを使用するため、インデックス未作成の項目は結果に含まれない。`content` は `similar-item { info, score }` を返し、`score` は内積で大きいほど近い
