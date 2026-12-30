# コアの口

アプリ・CLI・拡張機能・コアの窓は、名前付きパイプでコアにつなぐ。決まりの元は `core/core/proto`（`patchouli-proto`）にあり、操作の一覧は `ops.rs`、知らせの名前は `lib.rs` の `event` に書く。

Go のアプリは、接続・コアの起動・応答と知らせの型をまとめた `sdk/go` の `core` パッケージ（`github.com/4OF-fof/patchouli/sdk/go/core`）を使う。コアが返す形を変えたら、このパッケージの型も一緒に直す。

| 項目 | 値 |
| --- | --- |
| パイプ | `patchouli-core`（開発版は `patchouli-core-debug`） |
| 形 | 1 行に 1 つの JSON で JSON-RPC 2.0 |
| 口の版 | `1.0`。メジャーが違えば hello で断る |
| 知らせ | id のない `{"method":"event","params":{"event","library","data"}}` |

## hello

最初の要求。`window.show` と `core.stop` だけは hello の前でも受け付ける。`core.stop` はインストーラーが入れ替える前にコアを止めるもので、コアと同じ実行ファイルからの接続だけが使える。裏の処理を止めて終え、`{ pid, windows }`（コアとつないでいる窓のプロセスの ID）を返す。

```json
{
  "client": "app",
  "name": "素材管理",
  "protocol": "1.0",
  "permissions": ["item.read", "item.write"],
  "libraries": ["<ID>"]
}
```

| 欄 | 中身 |
| --- | --- |
| `client` | `app`・`cli`・`extension`・`window` |
| `name` | `app` では必須。コアの窓に出す |
| `extension` | `extension` のときの拡張機能の ID |
| `browser` | `extension` のときのブラウザ。拡張機能のホスト（`patchouli-cli`）が、起動した親のプロセスから決めて入れる（拡張機能が送った値は使わない） |
| `permissions` | 求める権限。省くと `cookie.send` のほかすべて。`cookie.send` は hello では求めても許さず、「権限の追加」で求める |
| `libraries` | 求めるライブラリの ID。`"*"` ならすべて。省くと許可済みのものだけ |
| `library` | params に `library` がないときに使うライブラリの ID。許可も求める |
| `paths` | `true` なら秘匿でないライブラリの中身をディスクの場所から直接読む（「中身の読み方」） |

初めての口と、許すかどうかをまだ決めていないライブラリを求めた口には、コアの窓で確かめてから答える（答えるまで待つ）。利用者は許すライブラリを選べる。選ばなかったライブラリはコアが覚え、次に求められても確かめず、許していないものとして扱う。1 つも選ばずに許したときは、`libraries` が空になる。許可済みの口がまだ許していない権限を求めたときも確かめ、断られると hello が -32001 で失敗する。`window` はコアがつないできたプロセスの実行ファイルを調べ、インストールした窓（`patchouli.exe`）でなければ断る。

返すもの：

```json
{
  "protocol": "1.0",
  "version": "0.3.0",
  "permissions": ["item.read", "item.write"],
  "libraries": [{ "id": "<ID>", "name": "素材", "secret": false, "open": true, "opening": false, "locked": false }],
  "methods": ["items.list", "..."],
  "connection": 3,
  "content": "http://127.0.0.1:<port>/<token>/",
  "paths": false
}
```

`libraries` には許可したライブラリだけを返す。`opening` は開いている途中で、写しがないと読み終えるまで長くかかる。`libraries.list` も同じ形で返す。秘匿ライブラリは、見せると決めた口にだけ返す。`connection` はこの接続の番号で、`note.update` などの `from` と比べて自分の送ったものを見分ける。`content` は中身を読む URL の頭で、この接続が切れると使えなくなる。`paths` はディスクの場所を渡すかで、`paths` を求めて `asset.read` を許された口だけ `true` になる。

### 権限の追加

`permissions.request`（`{ permissions }`）は、名乗ったあとに権限を足す。まだ許していない権限があればコアの窓で確かめ（`ask` の `kind` は `permission`）、許されたら口の記録に足す。断られても失敗にせず、変えずに返す。返すのは `{ permissions }`（この口に許した権限の全体）。

`cookie.send` は `items.importUrl` と `uploads.fetch` に `cookie` を渡すための権限で、この権限のない口が `cookie` を渡すと -32001 で断る。使う前に `permissions.request` で求める。

## エラー

| 番号 | 意味 |
| --- | --- |
| -32700 | JSON を読めない |
| -32600 | 要求の形が違う |
| -32601 | 操作がない |
| -32000 | 失敗。取り込みの操作では `data` に理由が入ることがある（「Web からの取り込み」） |
| -32001 | 権限がない |
| -32002 | 口のメジャーの版が違う |
| -32003 | 確かめが要る。`data` に中身が入る |
| -32004 | ライブラリが開いていない・秘匿ライブラリが閉じている |
| -32005 | アーカイブのパスワードが要る。`data` は `{ wrong }` で、渡したパスワードが違っていれば `wrong` が `true` |

-32003 の例：削除済みに同じ名前があるときは `{"kind":"trashed","names":[...]}` を返す。利用者に確かめ、`purgeTrashed: true` を付けて送り直す。`items.importData`・`items.importUrl`・`items.addLink` は確かめを求めず、削除済みを残して番号を付けた名前で置く。

## アプリの操作

一覧と引数は `ops.rs` の `OPS`。ライブラリを扱う操作は、どれも params の `library` で対象を決める。開いていないライブラリへの操作は、コアがその操作のあいだだけ裏で開いて行う。裏で開いたものは監視・サムネイル・AI を動かさず、次の起動で開き直すこともない。

`trash.list` は削除済みを削除した日時の新しい順に返す。1 件は `{ id, name, ext, note, folder, parent, filePath, at }` で、`folder` はふつうのフォルダ（中身ごと削除済み）、`parent` は入っていたフォルダの ID、`at` は削除した日時（RFC 3339）。サムネイルは完全に削除するまで残し、作ってあれば項目と同じ欄（`thumb`・`thumbPath`・`standardThumb`・`standardThumbPath`・`waveThumb`・`customThumb`・`fit`・`media`・`width`・`height`）で添える。中身の読み口の `thumb` と `standardThumb` も、削除済みの `id` で読める。削除済みのサムネイルは新しくは作らない。`query` を渡すと、`items.search` と同じ書き方と当たりで絞り、並びは変えない。中身ごと削除したフォルダは、フォルダの名前と場所だけで探す。`trash.restore` と `trash.purge` はこの `id` で受ける。

項目は `items.snapshot`（`{ items, folders, tagCovers, orphans, formats }`）でまとめて受け取り、以後は `library.changed` の差分で持ち続ける。`removed` はライブラリからなくなった項目の ID で、フォルダの移動などで場所が変わっただけの項目は `items` だけに入る。素材とサムネイルの中身は「中身の読み方」の URL から読む。

`orphans` は本体のファイルやフォルダが見つからない `.meta`。1 件は `{ meta, name, place, kind, candidates }` で、`place` はライブラリからのフォルダの並びを `/` でつないだもの（直下なら null）、`kind` は `asset`・`folderItem`（フォルダの素材）・`group`（フォルダ）、`candidates` は同じ場所にある付け直せる先の名前。どのアプリも `meta` を `orphans.relink`（`to` は `candidates` のどれか）か `orphans.discard` に渡して片付けられる。

`formats` はコアが扱えるファイルの形式を拡張子の順に並べたもの。1 件は `{ ext, plugin?, name, thumbnail, decoded?, link?, archive? }` で、受け持つプラグインが有効で動くものだけが入る。

| キー | 中身 |
| --- | --- |
| `ext` | 拡張子 |
| `plugin`・`name` | 受け持つプラグインの ID と名前。コアが自分で読むショートカットには `plugin` がなく、`name` は形式の名前 |
| `thumbnail` | サムネイルを作れるか |
| `decoded` | プラグインが `items.decoded` の画像を作れるなら `true` |
| `link` | ショートカットなら `true` |
| `archive` | `archive.*` で中のファイルの一覧と取り出しができるなら `true` |

`decoded`・`link`・`archive` は `true` のときだけ入る。アプリはアーカイブとして開けるかを `archive` で決め、拡張子の一覧を自分で持たない。アーカイブの中のアーカイブも、中のファイルの拡張子を同じ一覧で引く。プラグインは全ライブラリで共通なので、`formats` はどのライブラリでも同じになる。プラグインの追加・削除・有効と無効の切り替えなどでプラグインを読み直すと `library.changed` の `{ reset: true }` が届くので、`items.snapshot` を取り直す。

項目を返す操作と `library.changed` は、どれも同じ形で項目を返す。

| キー | 中身 |
| --- | --- |
| `id`・`name`・`ext` | ID・名前・拡張子。フォルダの素材の `ext` は種類（`<プラグイン ID>/<名前>`） |
| `note` | ノートなら `true` |
| `folder` | 入っているいちばん内側のフォルダの ID。ライブラリの直下なら `null`。名前と道筋は `folders` から引く |
| `tags`・`memo`・`mtime` | タグ・メモ・更新日時（ミリ秒） |
| `added` | ライブラリに追加した日時（RFC 3339）。記録を始める前に追加したものにはない |
| `url`・`aliases`・`excerpt`・`links` | あるときだけ。`excerpt` と `links` はノートの本文の抜粋とリンク先の ID |
| `width`・`height` | 大きさがわかるときだけ |
| `filePath`・`thumb`・`thumbPath`・`standardThumb`・`standardThumbPath` | 中身の場所とサムネイルの版（「中身の読み方」） |
| `waveThumb`・`customThumb`・`fit`・`media`・`print` | サムネイルの作り方と出し方。あるときだけ |
| `custom` | アプリごとの値（`{ <名前空間>: { <キー>: <値> } }`）。あるときだけ |

`custom` はアプリが項目に自由な値を付ける欄で、素材もノートも `.meta` に書く。どのアプリからも読め、書けるのは自分の名前空間だけ。名前空間は接続から決まり、アプリは hello の `name`、拡張機能は `extension:<ID>`、CLI は `cli` になる。`items.update` の `custom` に `{ <キー>: <値> }` を送ると、送ったキーだけを書き換える。値が `null` のキーは消す。

フォルダも、`items.snapshot`・`folders.list`（`{ folders }`）・`folders.create`・`library.changed` のどれも同じ形 `{ id, name, parent, dir, mtime }` で返す。`parent` は親のフォルダの ID（ライブラリの直下なら `null`）、`dir` はディスクの場所。道筋と、中にある項目の数は返さないので、アプリが `parent` と項目の `folder` から出す。

`items.details` は `ids` を受け、`[{ id, size, rows, url? }]` を `ids` の順に返す。`size` はファイルの大きさ（フォルダの素材は中身の合計）、`rows` はプラグインの詳細欄の行（`{ label, value, filter? }`）で、ノートでは空。ショートカットの `rows` は、1 件だけのときは裏でページを取り直し、終わったら `library.changed` の `details` で届く。まとめて取るときは写しにあるものだけを返す。

`items.delete` は `ids` をまとめて削除済みにし、消えた ID を 1 回の `library.changed` の `removed` で知らせる。削除できないものがあれば、ほかを削除してから失敗にする。

ファイルの中身を返す操作（`items.decoded`・`items.waveform`・`links.thumbnail`・`archive.waveform`）は `{ data }`（Base64）で返す。`items.decoded` は素材を元の大きさの PNG にする。形式を受け持つプラグインの `view` を使い、なければ画像を本体と OS の機能で読む。`items.export` の書き出し先と `orphans.relink` の付け直す先はアプリが利用者に選ばせて渡す。アーカイブの操作の `job` はアプリが決める番号で、`archive.stop` で止めるときに使う。

1 つの接続の要求はそれぞれ別に処理し、終わったものから答える。順番が要る要求は前の答えを待ってから送る。`hello` と `subscribe` だけは届いた順に処理し、答えてから次の要求を読む。

`archive.entries` は `{ path, size, encrypted, unnamed?, executable }` の一覧を、`archive.extract` は `{ id, filePath }` を返す。`encrypted` のものを取り出すには `password` が要る。目次も暗号化したアーカイブは `archive.entries` から要る。`archive.thumbnails` は `password` がなければ `encrypted` のものを飛ばす。パスワードを使って取り出したものは、ライブラリを閉じるときとコアを終えるときに消す。

ノートの同時編集は Yjs で行う。本文（前置きを除く）は Y.Text `body` で、位置は UTF-16 で数える。

1. `notes.join` で `{ state, peers, from }` を受け取り、`state`（Base64）を自分の Y.Doc に当てる。`from` は自分の接続で、知らせの `from` と比べて自分の分を見分ける。
2. 自分の更新は `notes.update` の `update`（Base64）で送る。更新は `note.update` で、自分の分も含めて全員に届く。
3. カーソルなどは `notes.awareness` の `state` で送る。中身はアプリどうしで決める。コアは送ったアプリの名前と色を添えて回す。
4. 閉じるときは `notes.leave`。切断したときも抜けたことになる。

コアは手が止まって設定の秒数（`noteDelay`、既定 3 秒）がたったら `.md` に書く。Yjs の状態は保存せず、参加者がいなくなれば捨てる。つなぎ直したときに前の Y.Doc と `state` に共通の書き手がいなければ別の Y.Doc なので、そのまま混ぜると本文が 2 重になる。

Go のアプリは `sdk/go/note` を使う。つなぎ直し・送る順番・カーソルの受け渡しは `note.Note` が受け持つ。カーソルの `state` は `{ anchor, head }` で、どちらも Yjs の相対位置（Base64）。カーソルがなければ欄を省く。

サムネイルなどを待っているか作っている項目は `work.snapshot`（`{ thumbnails, quietThumbnails, waveforms, inspections, checking }`。`checking` のほかは項目の ID）でまとめて受け取り、以後は `work` の知らせの差分で持ち続ける。

`work.request` で開いている素材（`priority` が `high`）と一覧に見えている素材を伝えると、コアはそれらのサムネイルなどを先に作る。頼みはライブラリと接続ごとに持つ。同じ接続の前の頼みは置き換え、切断したら捨てる。作る順は、開いている素材・見えている素材・アプリが見ているライブラリの残り・誰も見ていないライブラリ。同じ順位ならライブラリを順に回る。

アプリの設定のようにライブラリの外に置くものに秘匿ライブラリの中身が入るときは、`library.seal`（`{ text }`）で暗号化してから置き、`library.unseal`（`{ text }`）で戻す。どちらも `{ text }` を返す。鍵はライブラリの鍵とアプリの名前空間から作るため、ロックを解除しているあいだに暗号化したアプリだけが戻せる。秘匿でないライブラリでは失敗する。

`items.search`・`items.candidates`・`items.match` は、日の区切りに `tzOffset`（UTC からのずれ、分）と `today`（`{ weekday, day }`）を受け取る。渡さなければ UTC で数える。

`items.list` と `items.match` の `condition` は `{ match, rules }`。`match` は `all` か `any` で、`rules` には行 `{ field, op, values }` と、行をまとめたグループ `{ match, rules }` を並べる。グループの中にグループは入らない。`op` は `any`・`all`・`none`。形の合わない行は捨てる。

| `field` | 値 |
| --- | --- |
| `word` | 検索の語。`items.search` の `query` と同じ書き方で、値 1 つを 1 回の検索として扱う |
| `kind`・`tag`・`folder` | 種類の名前・タグ・フォルダの ID。タグとフォルダは子も含む |
| `age` | 更新日。`week`・`month`・`older` |
| `state` | `unsorted`（未整理）・`dup`（重複あり） |
| `<プラグイン ID>:<行の見出し>` | プラグインの詳細欄の行の値 |

`search.content`（`{ query, ids?, limit? }`）は内容が `query` に近い項目を近い順に返す。項目には `score` と、動画と音声では当たった区間の始まり `at`（秒）が付く。`ids` を渡すとその項目の中だけから探す。AI モデルが止まっていれば起動を待ってから答える。AI 機能か AI 検索が無効なら失敗する。`search.near`（`{ id, limit? }`）は `id` の項目に内容が近い項目の `{ id, score }` を 6 件まで返し、無効なら空を返す。

`folders.suggest`（`{ ids, into }`）は、`ids` の項目を `into` のフォルダのどれへ振り分けるかを `{ <項目の ID>: <フォルダの ID か null> }` で返す。決まらない項目は `null`。`into` の各フォルダとその中のフォルダにある、`ids` でない項目を例にし、中身か文章の近い例が多く入っているフォルダを選ぶ。例のないフォルダは、その名前で AI 検索して際立って当たった項目だけを選ぶ。AI 機能が無効なら失敗する。

### Web からの取り込み

`items.importData` は `data`（Base64）か `upload` のどちらか 1 つで中身を受け取る。大きなファイルは `uploads` で分けて送ってから `upload` を渡す。コアが取得したファイルも `uploads.fetch` で `upload` にでき、`items.duplicates` で保存先に同じ素材があるかを確かめてから取り込める。

| 操作 | params | 返すもの |
| --- | --- | --- |
| `uploads.begin` | | `{ upload }` |
| `uploads.append` | `{ upload, offset, data }`。`data` は Base64 で、1 回 8 MiB（デコード後）まで。`offset` が今の大きさと違えば失敗する | `{ size }` |
| `uploads.cancel` | `{ upload }` | |
| `uploads.fetch` | `{ url, page?, referer?, cookie?, userAgent?, accept? }`。`items.importUrl` と同じ決まりで取得する | `{ upload, final, type?, disposition? }`。`final` はリダイレクト後の URL、`type`・`disposition` は応答の Content-Type・Content-Disposition で、`items.importData` の同じ名前の引数に渡せる |
| `items.duplicates` | `{ library, upload }` | `{ items }`。そのライブラリにある、`upload` と内容が同じ素材。`upload` は残す |

`upload` は接続ごとに持ち、取り込んだとき・接続が切れたとき・10 分 `append` がないときに捨てる。取り込みに失敗したときは残る。合計は 2 GiB まで。権限は `asset.create`（`items.duplicates` は `item.read`）。

内容が同じ素材は、1 つのファイルの素材のうち、項目の `print`（大きさと、先頭と末尾の 8 KiB のハッシュ）が同じもの。ノートとフォルダの素材は比べない。

`items.importData` と `items.importUrl` に足せる引数：

| 引数 | 中身 |
| --- | --- |
| `name` | 省くと、`disposition`（RFC 6266 の `filename*` を優先）・`final` の最後の部分・`file` の最後の部分・`fallback`・`download` の順に決める。`items.importUrl` では応答の Content-Disposition・リダイレクト後の URL・`url` を使う |
| `disposition`・`final`・`file`・`type` | `items.importData` だけ。応答の Content-Disposition・リダイレクト後の URL・求めたファイルの URL・応答の Content-Type |
| `fallback` | ほかに手がかりがないときの名前 |
| `expect` | `image`・`audio`・`video`。中身が HTML・JSON・SVG 以外の XML・ただの文字なら `notMedia` で失敗する |
| `custom` | 呼んだ口の名前空間に書く値。`items.update` の `custom` と同じ |
| `url` | 項目の URL 欄。`items.importUrl` では取得するファイルの URL |
| `page` | `items.importUrl` と `items.addLink` だけ。取得元のページの URL |
| `userAgent`・`accept` | `items.importUrl` だけ（`userAgent` は `items.addLink` も）。送るヘッダー。User-Agent は省くと `Patchouli/<版>` |
| `referer`・`cookie` | `items.importUrl` だけ。送るヘッダー。Cookie は求めた URL と同じホストにだけ送り、`cookie.send` の権限が要る |
| `duplicate` | 保存先に内容が同じ素材があるときの扱い。`both`（省いたとき。取り込む）・`use`（取り込まずに、その素材に `tags` を足す）・`skip`（取り込まない）。取り込まなかったときは、その素材（複数あれば更新の新しいもの）に `duplicate: true` を付けて返し、`upload` は使い終えたものとして捨てる |

拡張子は中身の先頭のバイトで決める。形式が分かれば拡張子をその形式に直し（`a.jpg` の中身が WebP なら `a.webp`）、分からず拡張子もなければ `type` から付ける。Web からのもの（`upload`・`file`・`final`・`url` のどれかがあるものと `items.importUrl`）は `.url` にせず、空なら `empty` で失敗する。`expect` があるときも、空なら `empty` で失敗する。名前から作るときは、使えない文字と制御文字を `_` にし、Windows の予約名には前に `_` を足す。

Windows では、文書・アーカイブ・実行形式（`pdf`・`docx`・`zip`・`exe` など）を `file` か `url` 付きで取り込むと、ファイルに `Zone.Identifier`（`ZoneId=3`・`ReferrerUrl`・`HostUrl`）を付ける。`items.importUrl` では `ReferrerUrl` が `page`、`HostUrl` がリダイレクト後の URL。秘匿ライブラリでは付けない。

`items.importUrl` は本文を作業用のフォルダに書いてから取り込み、項目に `final`（リダイレクト後の URL）を足して返す。項目の URL 欄は `page` があれば `page`、なければ `url`。

- 接続 30 秒・応答のヘッダーまで 60 秒・本文の無通信 60 秒で打ち切る。Content-Length より短ければ `truncated` で失敗する。
- 接続の失敗と 408・429・500・502・503・504 は 3 回まで取り直す。間は 1〜30 秒で、`Retry-After` があれば従う。`Retry-After` が 120 秒を超えれば待たずに `rateLimited` で失敗する。429 で `Retry-After` がなければ 60 秒待ち、待つあいだはそのホストへのほかの取得も止める。
- 同じホストへは 2 本・全体で 4 本まで同時に取り、超えた分は待たせる。
- `page` のホストがプライベートなアドレスでなければ、最初の URL とリダイレクト先がループバック・プライベート・リンクローカル・CGNAT・ユニークローカル・未指定・マルチキャスト・ブロードキャスト（IPv4 射影を含む）に解決されたら `blocked` で断る。`page` がなければ確かめない。`items.addLink` は題名を取りに行くときに同じ確かめをする。

失敗は -32000 に `data: { reason, status?, retryAfter? }` を付ける。理由が決まらない失敗（引数の誤りなど）には `data` を付けない。

| `reason` | 意味 |
| --- | --- |
| `http` | そのほかの HTTP の失敗。`status` 付き |
| `unauthorized` | 401・403（チャレンジでないもの） |
| `challenge` | ボット対策のチャレンジ（`cf-mitigated: challenge`、Cloudflare・Akamai・DataDome・PerimeterX などの印のある 403・429・503） |
| `notFound` | 404・410 |
| `rateLimited` | 429 か、`Retry-After` が長すぎる。`retryAfter` は秒 |
| `tooLarge` | 2 GiB か、`uploads.append` の 1 回分を超えた |
| `notMedia` | `expect` に合わない中身 |
| `empty` | 中身が空 |
| `truncated` | 本文が途中で切れた |
| `timeout` | 時間内に応答がない |
| `network` | 接続できない |
| `blocked` | プライベートなアドレスに行こうとした |

## アプリの置き場

アプリはライブラリごとに、素材ではないファイルを置ける。ライブラリの `.patchouli/apps/<名前空間>/` に入り、項目ではないので一覧にも検索にも出ない。ライブラリと一緒に別の PC へ移り、秘匿ライブラリでは中身も名前も暗号化される。PC ごとの状態（窓の大きさやタブなど）は置かず、アプリ側に持つ。

| 操作 | 中身 |
| --- | --- |
| `data.list` | `{ files: [{ path, size, mtime }] }`。サブフォルダの中も含め、パスの順に返す |
| `data.read` | `path` のファイルを `{ data }`（Base64）で返す。なければ失敗にする |
| `data.write` | `path` に `text`（文字列）か `data`（Base64）を書く。一時ファイルに書いてから置き換え、途中のフォルダは作る |
| `data.remove` | `path` のファイルかフォルダを消す。なければ何もしない |

- 権限は要らず、そのライブラリに触れてよい口なら使える。読み書きできるのは自分の名前空間の中だけで、ほかのアプリのものは見えない。名前空間は `custom` と同じ決まりで、フォルダの名前に使えない文字は `%XX` にする（`extension:<ID>` は `extension%3A<ID>`）。
- `path` は `/` で区切る。`.` で始まる名前と、ファイル名に使えない文字は断る。
- ファイルの分け方と形式はアプリが決め、コアは中身を見ない。別の PC での変更と重なりにくいよう、1 つのまとまりごとにファイルを分ける。
- 画像などの大きなファイルは「中身の読み方」の URL から読む。
- 変わると、同じ名前空間の口に `data.changed` が届く。
- 閉じている秘匿ライブラリでは、解除の窓を出さずに -32004 で失敗する。ほかのライブラリは、閉じていても操作のあいだだけ裏で開く。

## 中身の読み方

素材とサムネイルの中身は hello が返した `content` に続けた URL から GET で読む。秘匿ライブラリも同じ URL で読める。ライブラリの ID と項目の ID は URL エンコードする。

| URL | 中身 |
| --- | --- |
| `<content><library>/<id>/file` | 素材のファイル。`archive.extract` が返した ID なら取り出したファイル |
| `<content><library>/<id>/thumb` | サムネイル |
| `<content><library>/<id>/standardThumb` | 利用者が設定した画像があるときの、素材から作ったサムネイル |
| `<content><library>/<id>/archive?path=<中のパス>` | アーカイブの中のファイルのサムネイル |
| `<content><library>/data?path=<パス>` | アプリの置き場のファイル（「アプリの置き場」） |

- 項目と知らせの `thumb`・`standardThumb` はサムネイルの版で、サムネイルがあるときだけ入る。作り直すと変わるので `?v=<版>` を付けて読む。素材のファイルには `mtime` を付ける。
- `v` を付けた URL は長く保存してよいと答える。秘匿ライブラリは `no-store` で答える。
- 読めるのは `asset.read` を許され、そのライブラリに触れてよい口だけ。アプリの置き場のファイルは `asset.read` がなくても読める。Range に応え、接続を続けて使える。
- 閉じているライブラリはコアが裏で開いて渡し、しばらく読まれなければ閉じる。閉じている秘匿ライブラリには 423 を返す。

hello で `paths` を求めて許された口には、秘匿でないライブラリの分だけディスクの場所も渡す。欄は `filePath`・`thumbPath`・`standardThumbPath`・`rootPath`（`library.info`）。コアを通さずに読めるので速い。秘匿ライブラリの分は上の URL で読む。

## 知らせ

`subscribe` で購読する。コアの窓にはすべて届く。

| 名前 | data |
| --- | --- |
| `library.changed` | `{ items, removed, folders?, tagCovers?, orphans?, problems }`。プラグインを読み直したときは `{ reset: true }`（`items.snapshot` を取り直す）、絞り込みの値が変わったときは `{ filters }`、タグの候補は `{ suggestions: { items } }`、素材の詳細は `{ details: { id, rows } }` |
| `libraries.changed` | なし。ライブラリの一覧を読み直す |
| `trash.changed` | なし |
| `thumbnail` | 作れたら `{ id, thumb, width, height, wave, custom?, standardThumb? }`、作れなかったら `{ id, failed: true }`、形式や大きさが分かったら `{ id, name, ext, fit, media, width, height }`、アーカイブの中のものは `{ archive: { job, id, path, thumb, width, height, wave, fit, media } }`（`thumb` が null なら作れなかった）。`thumb`・`standardThumb` は版 |
| `work` | `{ thumbnails, quietThumbnails, waveforms, inspections, checking }`。`checking` のほかは `{ count, added, removed }` で、待っているか動いている数と、前の `work` から増えた ID・減った ID。ライブラリごとに、そのライブラリの分を送る |
| `notice` | `{ id, level, text, count, section }` |
| `note.update` | `{ id, from, update }`。`update` は Yjs の更新（Base64）。`from` は送った接続で、コアがアプリの外の書き換えを混ぜたときは `null` |
| `note.awareness` | `{ id, from, name, color, state }`。`name` は送ったアプリの名前、`color` はその名前から決まる色（`#rrggbb`）、`state` は `notes.awareness` で送ったもの。抜けたときは `null` |
| `plugins.changed` | `{ logs, settings, data }`。変わったプラグインの ID |
| `data.changed` | `{ from, paths }`。アプリの置き場のファイルが変わった。同じ名前空間の口にだけ届く。`from` は変えた接続で、コアの外での変更なら `null`。`paths` にはフォルダのパスも入る。秘匿ライブラリでは、コアの外での変更は届かない |
| `core.stopping` | なし |

`notice` を購読したアプリがあればアプリが出す。なければコアの窓に `popup` で送る。

`notice.show`（`{ text, level? }`）は、コアの窓の Popup に出す。`text` の改行は行の区切りとして出す。Popup は幅 340 px（文の幅は約 280 px）・2 行までで、改行で分けた行も 1 行と数え、はみ出す分は出さない。

## コアの窓の操作

窓（`client: "window"`）だけが使える。権限は見ない。

| 操作 | params | 返すもの |
| --- | --- | --- |
| `core.status` | | `{ version, debug, startup, pending }` |
| `core.quit` | `{ mode }`（`ask`・`wait`・`stop`） | `ask` で処理が残っていれば `{ pending }`（実行中の処理の数）を返して終えない |
| `core.libraries` | | `[{ id, name, path, secret, open, opening, locked, count, size, lastOpened }]`。`opening` は開いている途中。`locked` は秘匿ライブラリで、鍵を開いておらずこの PC にも記憶していないもの |
| `core.library.open` | `{ id }` | |
| `core.library.close` | `{ id }` | 秘匿ライブラリは鍵も手放す |
| `core.library.add` | `{ path }` | ライブラリ |
| `core.library.create` | `{ path, name }` | ライブラリ |
| `core.library.createSecret` | `{ path, name, password, remember }` | ライブラリ |
| `core.library.rename` | `{ id, name }` | |
| `core.library.forget` | `{ id }` | 一覧から外す |
| `core.library.reveal` | `{ id }` | エクスプローラーで開く |
| `core.library.unlock` | `{ id, password, remember }` | |
| `core.clients` | | `[{ key, name, kind, allowed, permissions, libraries, secret, declined, connected, last, browser? }]`。`browser` は拡張機能が最後に接続してきたブラウザ。`libraries` は許したライブラリの ID の並びか `"*"`（あとから追加するものも含めたすべて）、`secret` はそのうち見せる秘匿ライブラリの ID、`declined` は許さないと決めたライブラリの ID |
| `core.client.set` | `{ key, allowed?, libraries?, secret? }` | 形は `core.clients` と同じ。外したライブラリは `declined` に入る |
| `core.client.cut` | `{ key }` | 今の接続を切る |
| `core.client.forget` | `{ key }` | 許可を忘れる |
| `core.client.audit` | `{ key }` | `[{ at, library, method, ids }]` |
| `core.asks` | | 確かめを待っているもの |
| `core.ask.answer` | `{ id, allow, libraries?, password?, remember? }` | |
| `core.work` | | `{ running, history }`。どちらも `[{ id, kind, library, done, total, doneBytes, totalBytes, state, error, at, cancelable, retry }]`。`kind` は `thumbnail`・`waveform`・`inspect`・`vector`・`suggest`・`import`・`trash`・`check`、`state` は `running`・`done`・`failed`・`canceled`。`total` が 0 なら総数は分からない。`doneBytes` と `totalBytes` は容量で数えた進み具合（バイト）で、数えない処理では `totalBytes` が 0 |
| `core.work.cancel` | `{ id }` | 実行中で `cancelable` のものを止める。取り込みは取り込む前に戻し、`items.import` は `canceled` を `true` にして返す |
| `core.work.retry` | `{ id }` | 履歴で `retry` のものを、失敗した項目についてやり直す |
| `core.plugins` | | `[{ id, name, version, description, builtin, dev, enabled, settings, commands, conflicts }]`。`builtin` は組み込みのプラグインで、`core.plugin.remove` はエラーになる。`dev` は開発用のフォルダから読んだプラグインで、`core.plugin.remove` は無効にするだけになる。`commands` は使う外部ツールで `[{ name, description?, optional, path?, fixed?, version?, problem? }]`。`path` は見つかった場所、`fixed` は指定した場所、`problem` は未検出や古いバージョンの知らせ（`{ level, text }`）。`conflicts` は `[{ key, plugins, chosen }]` で、`key` は `core.plugin.choose` に渡す |
| `core.plugin.install` | `{ zip }` | プラグイン |
| `core.plugin.enable` | `{ id, on }` | |
| `core.plugin.remove` | `{ id }` | |
| `core.plugin.setSetting` | `{ id, key, value }` | |
| `core.plugin.setCommand` | `{ name, path? }` | 外部ツールの場所を指定する。同じ名前のツールは全プラグインで共通。`path` がなければ PATH から探す |
| `core.plugin.logs` | `{ id }` | `[{ at, level, text }]` |
| `core.plugin.clearLogs` | `{ id }` | |
| `core.plugin.choose` | `{ key, plugin }` | 重なったときに使うプラグイン |
| `core.ai` | | `{ enabled, installed, downloading, size, need, failed, gpus, gpu, suggest, search }`。`size` はモデル全体の大きさ、`need` はそのうちまだダウンロードしていない大きさ（どちらもバイト）。`failed` は最後のダウンロードに失敗した理由で、中止したときと始め直したときは null。`suggest` は `confirm`・`off`。`gpu` は `auto`（AI エンジンに任せる）・`cpu`（GPU を使わない）か `gpus` の名前 |
| `core.ai.set` | `{ enabled?, suggest?, search?, gpu? }` | |
| `core.ai.download` | | |
| `core.ai.cancelDownload` | | |
| `core.ai.rebuild` | `{ library }` | |
| `core.settings` | | `{ startup, keepLogs, logLevel, popup, thumbThreads, thumbSize, noteDelay, commandPaths }`。`logLevel` は `info`・`debug`、`popup` は `auto`・`always`・`off`、`thumbSize` は `standard`・`large`、`commandPaths` は外部ツールの名前 → 場所 |
| `core.settings.set` | `{ patch }` | |
| `core.notices` | | `[{ id, level, text, count, section, at }]` |
| `core.notice.dismiss` | `{ id }` | |
| `core.setup` | | `{ cli, command, path, skills, extensions }` |
| `core.setup.path` | `{ on }` | |
| `core.setup.skill` | `{ dir, on }` | |
| `core.setup.extension` | `{ id, on }` | |

確かめ（`ask`）の形：

```json
{ "id": 3, "kind": "connect", "key": "app:素材管理", "name": "素材管理", "client": "app", "browser": null, "extension": null, "permissions": ["item.read"], "libraries": [{ "id": "<ID>", "name": "素材", "secret": false }] }
{ "id": 5, "kind": "permission", "key": "extension:<ID>", "name": "Web クリッパー", "client": "extension", "browser": "Firefox", "extension": "<ID>", "permissions": ["cookie.send"] }
{ "id": 4, "kind": "unlock", "library": { "id": "<ID>", "name": "秘密" }, "by": "素材管理" }
```

`connect` の `libraries` は、求められたうち許すかどうかをまだ決めていないもの。許すか断るかを答え、`libraries` に許すライブラリの ID を入れる。`permission` は `permissions.request` の確かめで、`permissions` はまだ許していない権限。許すか断るかだけを答える。`browser` と `extension` は拡張機能のときだけ入り、窓は「要求元」に出す。`unlock` は `password` と `remember` を付けて答える。窓に届く知らせは、上の表に加えて `ask`・`ask.closed`・`window.open`（`{ section, target? }`）・`popup`・`clients.changed`・`plugins.changed`・`ai.changed`・`settings.changed`。
