# プラグイン

プラグインで次の機能を追加できる。

| `types` の種類 | 機能                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------ |
| `format`       | アプリ標準では非対応のファイル形式のサムネイル・詳細表示・詳細欄・AI 解析・波形・アーカイブ |
| `link`         | URL のサムネイル・詳細表示・詳細欄・AI 解析                                                |
| `note`         | ノートのコードブロックの描画と `/` メニューの項目                                          |
| `page`         | 「すべて」と並ぶカスタム画面、画面から動かす裏の処理（job）                                |
| `action`       | 右クリックメニューの項目と、取り込み時・内容変更時・名前やタグやフォルダの変更時の自動処理（フック） |
| `inspect`      | 素材の詳細欄に追加する節と、検索に使う文                                                   |
| `folder`       | 1 つの素材として扱うフォルダ（フォルダの素材）と、中に素材を置くフォルダ（拡張フォルダ）の種類 |

| リファレンス               | 内容                                |
| -------------------------- | ----------------------------------- |
| [manifest.md](manifest.md) | `plugin.json` の仕様                |
| [wasm.md](wasm.md)         | WASM のロールとホスト関数           |
| [script.md](script.md)     | スクリプト（TypeScript）の API 仕様 |

## WASM とスクリプト

プラグインは WASM（`plugin.wasm`）とスクリプト（`script.js`）で構成し、どちらか一方のみでもよい。

| 構成要素   | 実装言語   | 実行環境                    | 処理するもの                                                                                                 |
| ---------- | ---------- | --------------------------- | ------------------------------------------------------------------------------------------------------------ |
| WASM       | Rust       | サンドボックス化された WASM | `format` とフォルダの素材のサムネイル・詳細表示の画像・詳細欄・AI 解析・波形・アーカイブ、`link` のサムネイル・詳細欄・AI 解析、`note` の描画、`page` の画面から呼ぶ処理と job、`action`、`inspect` |
| スクリプト | TypeScript | アプリ本体と同じ WebView    | `format` の詳細表示・一覧のカードのサムネイル・ホバー表示・埋め込み表示、`link` の詳細表示・ホバー表示・埋め込み表示、`note` の描画と `/` メニュー、`page` の画面、`inspect` の節の描画、`folder` の詳細表示・カードの表紙・種類の表示名 |

- サムネイル・AI 解析・job の取り込みのようにアプリが裏で作るものは WASM、画面への描画と、画面の操作によるライブラリの書き換え（項目の移動など）はスクリプトが受け持つ。スクリプトからは `api.call` で同じプラグインの WASM を呼び出せる
- WASM は `plugin.json` の `permissions` に指定した操作だけを行え、通信先は `fetch` に指定したホストに限られる
- スクリプトはアプリ本体と同じ権限で動作し、ライブラリ全体の読み取り・編集・削除、アプリの操作、外部との通信を行える。プラグイン一覧の権限欄には「スクリプト」と表示される。`fetch` の通信先の制限は `api.fetch` にだけ適用される
- WASM から `commands` で実行する外部コマンドは、サンドボックスの外でアプリ本体と同じ権限で動作する

## 作成手順

1. [patchouli-plugin-template](https://github.com/4OF-fof/patchouli-plugin-template) をコピーする。`patchouli/` は SDK（型定義・CLI・WIT）のため編集しない。
2. 必要なツールをインストールする。
   - Node 22.18 以上（TypeScript 製の CLI を直接実行するために使用）
   - pnpm
   - Rust と `rustup target add wasm32-wasip2`（WASM をビルドする場合）
3. `plugin.json` に ID・名前・バージョンと `types` を設定する（[manifest.md](manifest.md)）。
4. スクリプトは `script.ts`（[script.md](script.md)）に実装する。WASM を使用する場合は `Cargo.toml` と `src/lib.rs`（[wasm.md](wasm.md)）を追加する。スクリプトを使用しない場合は `script.ts` を削除する。
5. ビルドする。

   ```bash
   pnpm install
   pnpm run build
   ```

   - `dist/` に `plugin.json`・`plugin.wasm`・`script.js` が出力される
   - `plugin.wasm` は `Cargo.toml` がある場合に `cargo build --release --target wasm32-wasip2` でビルドされる。WASM の SIMD（`simd128`）は有効になる
   - `script.js` は `script.ts` を esbuild で単一の ES モジュールにバンドルしたもの。`@patchouli/plugin` は SDK に解決される。入口は `script.ts` だけで、`script.tsx` は読まない（JSX は別のファイルに書いて import する）
   - `.tsx`・`.jsx` は Solid の JSX として変換され、`solid-js`・`@solidjs/web` はアプリ本体の読み込んだものを参照する（[Solid で描く](script.md#solid-で描く)）
   - `.module.css` は CSS Modules として `script.js` に入る。素の `.css` は読み込めない（[独自のスタイル](script.md#独自のスタイル)）
   - `plugin.json` の `icons` に書いた SVG は確かめてから同じパスに写す（[icons](manifest.md#icons)）

6. アプリで動作確認する。設定の「開発者モード」を有効にし、次のいずれかを登録して「再読み込み」を押す。
   - 開発用プラグインのフォルダ：プラグインの親フォルダを登録する。直下のサブフォルダのうち `plugin.json` があるもの（`dist/` など）が読み込まれる
   - プラグインのリポジトリ：プラグインのフォルダを登録する。`pnpm run zip` で作成した `<id>-<version>.zip` が読み込まれる
   - 開発者モードのとき、プラグインの詳細画面の「ログ」に `host::log` の出力と、WASM の関数が返したエラー・スクリプトの読み込みと描画の失敗が表示される（プラグインごとに新しい 300 行まで）
7. パッケージを作成する。

   ```bash
   pnpm run zip
   ```

   - `<id>-<version>.zip` が出力される。アプリの「プラグイン」画面の「プラグインを追加」から選択してインストールできる
   - GitHub Releases に ZIP ファイルを添付すると「プラグインを追加」にリポジトリ URL を入力してインストールできる。リリースの ZIP ファイルが 1 つならそのファイル、複数ある場合は `<id>-<version>.zip` の名前のファイルが使用される。リリースタグは `v<version>` とする

ビルド用 CLI の実体は SDK の `cli.ts` であり、`pnpm run build` / `pnpm run zip` から呼び出される。

```bash
node patchouli/cli.ts build [フォルダ] [--out <dir>] [--no-wasm]
node patchouli/cli.ts zip [フォルダ] [--out <file>]
```

- `build` は、まず `plugin.json` を確かめる。アプリが読み込むときの検証のうち、`plugin.json` だけで分かるものを同じ規則で行い、エラーがあれば失敗し、警告は表示して続ける
- `build` の `--out` は出力先のフォルダ（既定は `dist/`）。中を消してから作るため、ほかのファイルを置いたフォルダを指定しない
- `build` の `--no-wasm` は `Cargo.toml` があっても `plugin.wasm` を作らない。スクリプトだけを作り直すときに使う
- `zip` は `dist/` に WASM も含めてビルドし直してから ZIP にする。`--out` は ZIP の出力先（既定は `<id>-<version>.zip`）

## SDK の更新

1. 最新の patchouli-plugin-template の `patchouli/` を、自分のプラグインの `patchouli/` に置き換える。
2. `package.json` の `solid-js`・`@solidjs/web`・`@solidjs/compiler` の版をテンプレートにそろえ、`pnpm install` する。
3. WIT のバージョン（`patchouli/wit/plugin.wit` の `package patchouli:plugin@…`）が変わっていれば、`src/lib.rs` の `include` の `@…` を合わせる。
4. ビルドし直す。

- SDK のバージョンは WIT のバージョンと同じで、ビルドすると `script.js` にも書き込まれる
- アプリは、同じマイナーバージョン（`1.0` 以降は同じメジャーバージョン）で、アプリのバージョン以下の SDK でビルドした WASM とスクリプトを読み込む。マイナーバージョンが上がったらビルドし直す
- パッチバージョンの変更は関数などを足しただけなので、前のパッチバージョンでビルドしたものもそのまま読み込める

## インストールと更新

- プラグインの実体はアプリデータフォルダ内の `plugins/` 下にライブラリごとに保存される。ライブラリ側の `.patchouli/library.json` の `plugins` にはバージョン・取得元・ハッシュ・GitHub のリリースタグのみが記録される
- インストール前には使用する権限・外部ツール・接続先ホスト・スクリプトの有無を確認ダイアログに表示する。更新時は以前のバージョンから権限が増えた場合のみ確認ダイアログを表示する
- GitHub からインストールしたプラグインは一覧の「更新を確認」で最新リリースを確認できる。記録されたタグより新しいリリースがあれば「`<タグ>` に更新」ボタンが表示される。プレリリースを含めるかはプラグインごとに切り替えられる（既定はオフ）
- ライブラリに記録があるものの端末にインストールされていない場合は、記録されたバージョンと最新リリースのどちらをインストールするか選択できる。記録されたバージョンをインストールする際はハッシュも検証される

## 実装例

コア機能（`app/plugins/`）も同じ仕組みで実装されている。

| コア機能  | `types`  | 構成                                                                                |
| --------- | -------- | ----------------------------------------------------------------------------------- |
| `image`   | `format` | WASM の `thumbnail`・`details`・`excerpt`。ホスト関数の `image-size`・`image-thumbnail` を使用 |
| `video`   | `format` | WASM の `thumbnail`・`details`・`excerpt`。ホスト関数の `media-info`・`video-frame`・`decode-audio` を使用 |
| `audio`   | `format` | WASM の `thumbnail`・`details`・`excerpt`・`waveform`。ホスト関数の `media-info`・`decode-audio` を使用 |
| `archive` | `format` | WASM の `archive`                                                                   |
| `youtube` | `link`   | WASM の `link-thumbnail`・`link-details` と `host::fetch`、スクリプトの `links`     |
| `mermaid` | `note`   | スクリプトの `code` と `slash`                                                      |

ノートの `math` コードブロックと `$…$`・`$$…$$` の数式描画はアプリ本体が処理する。
