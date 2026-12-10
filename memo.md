# 0.2.0 の後の移行

## 方針

- 0.2.0 はインストーラーで入れてふだん使いし、固定する。今の画面を外部の口につなぎ直す移行はしない。
- 0.3.0 は作り直しとする。満足のいく形で 0.3.0 をリリースしてから乗り換え、そのときに移行ツールでライブラリを変換する。
- 本体（patchouli）はタスクトレイに常駐する Rust のコアアプリにする。Tauri は外す。素材の画面は持たないが、ライブラリの切り替えや設定などの軽い窓は持つ。
- 素材管理と ComfyUI は GPUI か myGo（egoist/mygo）で別アプリとして作り直し、外部の口でコアにつなぐ。
- 作業はブランチ `resident-core` で行う。

## 決まったこと

選んだ答えは Artifact のページ（下の「決まっていないこと」）に保存してある。ここには前提になるものを写す。

- 識別子は `dev.4of.patchouli.core`。設定・データ・パイプ・スタートアップの登録を 0.2.0 と分ける。
- 版は全体で 1 つ、0.3.0 から。リポジトリはコアと素材管理を 1 つにし、ComfyUI は別。
- 口の版は、メジャーが違えば接続を断る。マイナーだけが違うときは、使える操作を確かめて動くならそのまま動かす。
- ライブラリの形式は今の形を土台に見直す。`.meta` はそのままにし、タブや履歴などライブラリに要らなくなるものは外す。
- 作る順番はコアが先。OS は Windows を先にし、ほかの OS に備える。
- コアの窓は GPUI で作り、問題があればほかの技術を考える。条件は軽く（常駐中の負荷がほとんどない）、速く開くこと。中身は、つないでいるアプリの一覧・裏の処理の進み具合・設定・接続の許可の確認・秘匿ライブラリのパスワードの入力・エラーの知らせ（Popup）。ライブラリの一覧と切り替えも持つので、フォルダの選択もコアが出す。
- コアはアプリを起動しない。コアを終えたら、アプリは「コアが止まった」と出し、コアを起こし直すボタンを出す。
- エラーはコアの Popup でも知らせ、アプリにも送る。両方に重ねて出さない工夫が要る。
- アプリの状態（タブ・分割・ピン・スマートフォルダ・履歴）はアプリが持つ。秘匿ライブラリの扱いはコアが受け持つ。スマートフォルダの条件の判定はコアの規則で行う。
- 秘匿ライブラリでもアプリの状態は平文で置く。守るのは素材の中身なので、アプリの状態には ID だけを置き、中身が出ない作りにする。
- ノートの本文は、コアが同期サーバーのようになって CRDT で同時編集する。アプリ向けに SDK を用意する。`.md` へは手が止まったときと閉じたときに書き、外での書き換えは差分を取り込んで流す。ほかのアプリのカーソルは見せる。
- ライブラリの形式：`.meta`・リンクの項目・`library.json`・タグの説明・独自のサムネイル・分類の記録・`secret.json` は残す。`history.json`・`state.sqlite`・`lock`・`plugins/`・拡張フォルダの印（`patchouli-type`・`patchouli-assets`）は外す。削除済みは `.meta` に印を付ける論理削除にし、完全に削除するときに OS のごみ箱へ移す。
- 秘匿ライブラリは、人が操作するもの（クリッパー・アプリ）には見せ、エージェントが操作しうるもの（CLI）には見せない。
- 口の通知は作りながら決める。権限の名前は「対象.操作」（`asset.read` など）にする。
- 同時に開けるライブラリは 1 つ。どのアプリからでも切り替えられる。読み取りは写しから行い、書き込みを待たない。元に戻すはアプリが逆の操作を送る。
- ログはファイルに出す。最後に起動したときの分は常に残し、それより前は設定で残す。
- 文章を作る LLM は ComfyUI アプリが自分で起動する。AI の自動タグ・内容検索・近い項目はコアに残す。
- 今もクリッパーと自分のアプリは、開いている秘匿ライブラリを使える。使えないのは CLI だけ（`src/remote/server.rs:158`）。

## コアとアプリの切り分け

どのアプリから使っても同じ結果になるべきものはコアに、見せ方と操作の流れはアプリに置く。

| 区分 | 機能 | 今の場所 |
| --- | --- | --- |
| コア | ライブラリ（開く・切り替え・名前の変更・一覧から外す・秘匿） | `open_library`・`switch_library`・`rename_library`・`forget_library`・`unlock_library` |
| コア | 項目の読み書き（取り込み・保存・名前・移動・削除・ノートの本文・フォルダ・タグ・タグの表紙・メタデータの付け直し） | `commands/library.rs` |
| コア | 削除済みと整理 | `trash_list`・`restore_trashed`・`purge_trashed`・`core/src/tidy.rs` |
| コア | 生成物（サムネイル・波形・独自のサムネイルの保存・リンクのページとサムネイル・アーカイブ） | `commands/thumb.rs`・`commands/archive.rs` |
| コア | 検索と AI（項目の検索・内容の検索・近い項目・自動タグ・タグの提案） | `search_items`・`search_content`・`near_items`・`auto_tag`・`suggest_tags` |
| コア | プラグイン（入れる・更新・設定・ログ・モデル・表示用の画像と詳細・詳細欄の節・絞り込みの値・フック） | `commands/plugin.rs` |
| コア | 常駐と外部の口（トレイ・スタートアップ・権限・CLI・skill・拡張機能の登録・キャッシュ） | `shell/tray.rs`・`shell/startup.rs`・`remote/`・`cache_usage` |
| コア | 優先度（アプリが開いている・見えている項目を伝え、コアがその生成を先にする） | `opened_items`・`seen_items`・`core/src/priority.rs` |
| コア | ライブラリの規則（下の節） | `app/src/model/` |
| アプリ | 画面の骨組み（窓・タブ・ペイン分割・別ウィンドウ・Peek・サイドバー・帯・通知・タブを運ぶ窓） | `app/src/shell/`・`app/packages/frame`・`shell/ghost.rs` |
| アプリ | 一覧の表示（カードの並べ方・段の高さ・選択・ホバー表示） | `app/src/media/JustifiedList`・`model/prefs.ts` |
| アプリ | 素材の表示（画像の拡大・動画と音声の再生・内蔵ブラウザ・mermaid と youtube の表示） | `app/src/media/`・`shell/web.rs` |
| アプリ | ノートの編集 | `app/src/editor/` |
| アプリ | OS の操作（エクスプローラーで表示・既定のアプリで開く・URL を開く・音） | `reveal_item`・`open_item_default`・`open_url`・`app/src/shell/sound.ts` |
| アプリ | 見た目の設定（配色・窓の背景・表示） | `model/colorScheme.ts`・`set_window_background` |
| アプリ | 画面の状態（開いていたタブ・ピン・開いた履歴・タグの履歴）。今はコアの `state.sqlite` と `history.json` に保存している | `save_tabs`・`save_state`・`open_history`・`tag_history`・`core/src/workspace.rs` |
| アプリ | 裏の処理の進み具合の表示。コアは通知を送るだけ | `app/src/app/background.ts` |
| 分担 | ファイルのドロップ。アプリがパスを渡し、判定と取り込みはコアが行う | `inspect_drop`・`import_files` |
| 分担 | ダイアログが要る操作（ライブラリを選ぶ・書き出し先・独自のサムネイル・保存先）。アプリが選ばせてコアが実行する | `choose_library`・`export_items`・`pick_custom_thumb`・`Host::save_file` |
| 分担 | 設定。コア（ライブラリ・AI・常駐・外部の口・プラグイン）とアプリ（配色・表示）に分ける | `app_settings` |
| 分担 | 接続の許可の確認と知らせ。許可の確認はコアの窓で出し、知らせはコアの Popup とアプリの両方に送る | `remote_asks`・`answer_remote` |
| なくす | スクリプト・右クリックメニュー・job・コードブロックのための口 | `run_op`・`plugin_call`・`page_call`・`render_code`・`item_menu`・`run_item_menu`・`start_job`・`stop_job`・`jobs`・`plugin_log` |
| なくす | 画面にファイルを渡す独自スキームと asset プロトコル | `src-tauri/src/lib.rs:173`・`182` |

コアが画面側に求める `Host`（`core/src/app.rs`）の 3 つは次のように置き換える。

- `emit`：接続しているアプリへの通知にする。
- `allow_dir`：asset プロトコルとともになくす。
- `save_file`：アプリがダイアログを出し、選んだパスをコアに渡す形にする。

## ライブラリの規則はコアに移す

今は画面側の TypeScript にあり、コアの `search_items` は当たりを返すだけで順位付けや絞り込みは画面が行っている。これをコアに移して外部の口で結果を返し、どのアプリと CLI でも同じ結果にする。アプリは先に画面へ反映してから保存してよいが、正しい値はコアが決める。

| 規則 | 今の場所 |
| --- | --- |
| 検索の解釈・順位付け・候補の札 | `model/search.ts`（`parseQuery`・`rankHits`・`candidates`） |
| 絞り込みの条件とスマートフォルダの判定（未分類・重複あり・期間・プラグインの値） | `model/condition.ts`（`matcher`） |
| 並べ替え | `model/filter.ts` |
| タグの階層（`親/子`）・名前の衝突・名前の変更 | `model/library.ts`（`hasTag`・`tagClash`・`withRenamedTag`） |
| ノートのリンクの形（`patchouli:`）・見出し・新しいノートの名前 | `model/library.ts`（`refsOf`・`headingsOf`・`newNoteName`） |
| 文字のそろえ方（濁点・半角） | `model/search.ts`（`fold`） |

スマートフォルダは今、条件の形を画面が決め、コアは中身を見ずに保存している（`LibraryState::smart_folders`）。条件の形と判定はコアで決め、保存はアプリが行う。

## データの通り道

- 素材とサムネイルの中身：アプリがコアからパスを受け取り、ディスクから直接読む。
- 一覧（メタデータ）：開くときにまとめて受け取り、アプリのメモリに持つ。以後は差分を通知で受け取る。
- 書き込み（作成・移動・名前・削除・タグ）：コアを通す。まとめて行う操作は ID の配列で 1 回呼ぶ。
- 秘匿ライブラリ：ファイルを暗号化している（`store/vault.rs`）ので、中身もコアが復号して渡す。

アプリが直接書いたファイルは、コアからはアプリの外での変更に見え、`library/watch.rs` の突き合わせを待つことになる。

2026-12-10 に名前付きパイプで測った値（Node。Rust ならさらに速い）：

| 内容 | コア経由 | 直接読む |
| --- | --- | --- |
| 小さな要求の往復 | 約 20 µs | |
| 10 万件の一覧（JSON で 31 MB） | 転送 26 ms と読み込み 84 ms | |
| サムネイル相当（300 KB）1 枚 | 0.37〜0.40 ms | 0.13〜0.18 ms（OS のキャッシュに乗った状態） |

遅くなりうるところ：

- 1 件ずつ問い合わせる口。カードごとに呼ぶと 10 万件で 2 秒かかるので、一覧はまとめて渡して差分を通知する。
- コアのロック。開いているライブラリは 1 つの Mutex（`core/src/session.rs:16`）で守っていて、操作は順に処理される。外部の口は接続ごとにスレッドを立てる（`src-tauri/src/remote/server.rs:62`）が、このロックで待つ。読み取りが書き込みを待たない作りにする。
- 口の作り方。受け取りを素朴に組み立てると 31 MB の転送に 1,157 ms かかり、直すと 26 ms になった。

## プラグイン

WIT のプラグインはライブラリの解釈だけにする。今の解釈のプラグイン（image・video・audio・archive・youtube・unitypackage）が使う import は `host` だけ。

- 残す export：`thumbnail`・`view`・`details`・`excerpt`・`waveform`・`archive`・`link-thumbnail`・`link-details`・`link-excerpt`・`inspect`
- 外す export：`menu`・`call`・`job`・`code`
- 外す import：`models`・`items`・`notes`・`search`・`export`・`files`・`task`・`socket`
- `plugin.json` の `types` は `item`（`files`・`links`・`kinds`・`inspect`）を中心にし、`note`・`folder`・`menu` をなくす。
- スクリプトの仕組み（`script.ts`・`definePlugin`・`screens` など）をなくす。`core/build.rs` の `UI_PLUGINS`、`app/src/plugins/`、`PluginView` も外す。
- SDK（`@patchouli/plugin`）は WIT とビルドの CLI だけにする。`scripts/plugin-sdk.ts` の ui・motion の型の書き出しと `solid-js` の版合わせをやめる。
- テンプレート（`patchouli-plugin-template`）とドキュメントサイトの `docs/plugins/` を書き直す。

| プラグイン | 扱い |
| --- | --- |
| image・video・audio・archive・unitypackage | そのまま |
| youtube | WASM の部分だけ残す。表示は画面アプリ |
| mermaid | 画面アプリに移す |
| ComfyUI | 生成情報の読み取り（`inspect`）と拡張フォルダの種類を解釈のプラグインに残し、生成画面などは別アプリにする |
| convert・sorter | 削除する |
| project | 削除する |

ComfyUI・sorter・convert のソースは、`node_modules` と `target` を除いて `../patchouli-plugin/archive/` に zip で置いた（2026-12-10）。`.git` も含むので、ComfyUI と sorter は履歴ごと戻せる。0.2.0 は開発者モードの `pluginDirs` で各ソースの `dist/` を読んでいた。ふだん使いには、その `dist/` を固めた `../patchouli-plugin/archive/install/` の zip をプラグインとして入れる。

削除に合わせて、移行ツールの sorter の処理（`patchouli-migrate/examples/legacy.rs:765`）とドキュメントの参照（`docs/migrate/index.md:101`・`docs/plugins/reference/script.md:131`）を消す。

## 段階

1. コアを画面のない常駐アプリにする。画面向けの Tauri コマンド・内蔵ブラウザ（`shell/web.rs`）・`shell/ghost.rs`・独自スキームを外し、トレイ・スタートアップ・外部の口・`shell/os.rs` を残す。`Host` を置き換え、画面の状態をアプリ側へ移し、設定を分ける。
2. 外部の口を画面アプリが使える大きさにする。今の操作（items・notes・tags・folders・search・export）に画面が使う操作を足し、通知の購読（`library-changed`・`trash-changed`・`thumbnail`・`plugin-jobs`・`work` など）を足す。ライブラリの規則をコアに移す。CLI とクリッパー（Native Messaging）を合わせる。
3. プラグイン機構を解釈だけにする（上の節）。
4. 画面アプリを作り直す。素材管理（今の `app/src` は 32,699 行、`app/packages` は 7,445 行）と ComfyUI（TS 28,699 行・Rust 3,438 行）。ComfyUI の WASM の処理（ComfyUI の起動・WebSocket・学習）はアプリの中で書く。見た目は `docs/design.md` のトークンを GPUI か myGo の側で作り直す。
5. 片付け。`app/` の SolidJS の画面・`app/packages`・Storybook・`scripts/check-css.ts`・`docs/design.md` を消す。`app/src/dev/samples/spec.ts` から動作確認用ライブラリを作る仕組みは画面から切り離して残す。AGENTS.md・版の置き場と CI・ドキュメントサイトの画面の説明を書き直す。

## 決まっていないこと

決めることと作業は、7 枚のシートにして Artifact「移行の作業と決めること」（https://claude.ai/artifact/LMdkRUca7UjQqMC4QWAxjq）にまとめた。選んだ答えはページの db（`answers/<項目の ID>`）に保存される。下はその中の大きなもの。

コアから先は今の段階では決めにくいので、コアだけを細かく決めるページを Artifact「コアの仕様を決める」（https://claude.ai/artifact/FEeNYUrT5dmgsKmtS6bg1V）に分けた。答えの置き方は上と同じ。

- 画面アプリの技術（GPUI か myGo）。動画と音声の再生・ノートの編集と IME・Web の表示（内蔵ブラウザ・mermaid）・大量のサムネイルの一覧・OS とのドラッグ＆ドロップ・複数ウィンドウを試作で確かめてから決める。myGo は v0.3 台。
- コアの最低限の画面。Tauri を残して設定の窓だけ WebView にするか、tray-icon などで作るか。接続の許可の確認・トースト・設定をどう出すか。
- 別アプリへの受け渡し。素材管理の右クリックから ComfyUI の欄へ渡すような連携を、コアの仲立ちで作るか。
- 別アプリのデータの置き場。ComfyUI のプリセット・辞書・学習セットは、今はライブラリの拡張フォルダ（`comfyui/preset` など）とプラグインのデータ（`get-data`・`set-data`）にある。
- 解釈のプラグインに `commands`（外部コマンド）と `hook` を残すか。
- リポジトリの分け方と版。版は今 `app/package.json` の 1 か所で、`scripts/check-version.sh` と CI もそこを見ている。コアとアプリのあいだの口の版も決める。
- 大きな一覧を渡す形式（JSON のままか、ほかの形式や分割か）と、読み取りが書き込みを待たないロックの作り。
