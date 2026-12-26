# AGENTS.md

## 進め方

- 仕様や設計は勝手に決めない。選択肢を示して決めてもらう。
- テストは依頼されたときだけ書く。
- 実際の素材ライブラリには手を出さない。動作は動作確認用ライブラリ（`example/dev-library/`）で確認する。

## 構成

| 場所 | 中身 |
| --- | --- |
| `core/` | 常駐するコア（Rust のワークスペース）。`core/core` がライブラリと規則、`core/cli` が CLI、`core/plugins` が標準プラグイン（WASM） |
| `core/window/` | コアのトレイと窓（GPUI）。GPUI が重いため、別のワークスペースとして自分の `Cargo.lock` と `target` を持つ |
| `client/voile/` | 素材管理の Voile（myGo）。決まりは [docs/voile/](docs/voile/README.md) |
| `sdk/go/` | コアとの通信の Go ライブラリ |
| `sdk/kit/` | 左の列・真ん中・右の列で組む myGo のアプリの骨組み。見た目は持たない |
| `sdk/md/` | myGo のアプリの Markdown のエディタと表示。数式と図も描く。見た目は持たない |
| `sdk/plugin/` | プラグインの SDK（WIT と CLI） |
| `scripts/` | 動作確認用ライブラリ・インストーラー・SDK のコピーなどのスクリプト。Node が `.ts` を直接実行する |

コアの操作と知らせは [docs/core-protocol.md](docs/core-protocol.md) に書く。

## 動作確認用ライブラリ

- 内容は `scripts/dev-library-spec.ts` の 1 か所で定義する。変えるときはここを編集する。
- `example/dev-library/` は `node scripts/dev-library.ts` で生成する（`ffmpeg` が必要）。再生成するたびに上書きされるため、直接編集しない。
- 負荷検証時は `node scripts/dev-library.ts --stress` で `example/stress-library/` に大規模ライブラリを生成し、`PATCHOULI_LIBRARY` で開く。内容は `stressSpec` で定義する。
- 開発中のコアは既定でこのライブラリと `example/dev-plugins/` のプラグイン保存先を使用する。プラグイン保存先はライブラリを再生成するたびに空にする。設定は `example/dev-settings.json` に保存する。
- 開発時のみ有効な環境変数：`PATCHOULI_LIBRARY`（開くライブラリ）、`PATCHOULI_PLUGIN_DIR`（プラグインの保存先）、`PATCHOULI_NO_COMMANDS`（`ffmpeg,magick` のように指定したコマンドを未検出扱いにする）、`PATCHOULI_EMBED_DIR`（AI 機能のモデルの保存先。既定は `example/dev-embed/`）、`PATCHOULI_PLUGIN_WORK_DIR`（プラグインの作業フォルダ（`commands::work-dir`）の置き場。既定は `example/dev-plugin-work/`）。リリースビルドには含めない。
- ライブラリの仕様が決まったり変更されたりしたら、定義と生成スクリプトにも反映する。

## プラグインの SDK とテンプレート

- SDK（build / zip の CLI・WIT）の元ファイルは `sdk/plugin/` にあり、`@patchouli/plugin` パッケージとして定義する。編集したら `node scripts/plugin-sdk.ts` で別リポジトリのテンプレートと隣に並べたプラグイン（`../patchouli-plugin/patchouli-plugin-*/patchouli/`）にコピーする。0.3.0 への移行が終わるまではほかのリポジトリを変えないため、実行しない。プラグインは `patchouli/` を `link:./patchouli` で依存する。コピー先は直接編集しない。
- コピーするとテンプレートの `plugin.json` の `version` が本体の版に書き換わり、push するとその版でテンプレートがリリースされる。SDK の `package.json` の `version` は WIT の版になる。
- CLI は `.ts` のまま `bin` にしている。`link:` なら実体が `node_modules` の外にあるので Node が型を外して動かせる。`node_modules` の中に入れて配るときは JS にする。
- npm には公開しない。外部のプラグイン作成者は SDK を同梱した [patchouli-plugin-template](https://github.com/4OF-fof/patchouli-plugin-template) をコピーして使用する。
- プラグインのドキュメントは別リポジトリのドキュメントサイト（`../patchouli-app/patchouli-docs/`）の `docs/plugins/` にある。
- プラグインはライブラリの解釈だけを行う。`plugin.json` の `types` の `item`（`files`・`links`・`kinds`・`inspect`）に書いた形式のサムネイル・詳細・区間データなどを、権限を制限した WASM（`plugin.wasm`）が作る。
- 標準プラグインの WASM は `core/core/build.rs` がビルドし、コアの実行ファイルに入れる。

## コアとの通信の Go ライブラリ

- 接続・コアの起動・応答と知らせの型は `sdk/go/core`（モジュールは `github.com/4OF-fof/patchouli/sdk/go`）にまとめる。Go のアプリは自分で型を書かずにこれを使う。ノートの同時編集は `sdk/go/note` を使い、Yjs（`github.com/Deln0r/ygo`）をアプリから直接触らない。
- Voile（`client/voile/`）・Drawcia（`../patchouli-app/patchouli-drawcia/`）・Velvet（`../patchouli-app/patchouli-velvet/`）は、`go.mod` の `replace` で手元の `sdk/go` を参照する。
- 接続・起動待ち・許可待ち・つなぎ直しをまとめて扱うときは `core.Session` を使う。
- コアが返す形を変えたら、`sdk/go/core` の型と `docs/core-protocol.md` も一緒に直し、使っているアプリをすべてビルドして確かめる。

## 画面の骨組みと見た目

- `sdk/kit`（モジュールは `github.com/4OF-fof/patchouli/sdk/kit`）には、見た目によらない骨組みだけを置く。窓・3 つの列の並べ方と開閉と幅・履歴・知らせとポップオーバーの仕組み・文字とアイコンの位置合わせ・日時・画像を縮めて読む処理・ライブラリの印の色・共通のアイコン。myGo のアプリは `go.mod` の `replace` で手元のものを参照する。
- 配色・寸法・動きと、ボタン・欄・節・一覧の行・カード・ダイアログなどの部品は、アプリがそれぞれ持つ。ほかのアプリと同じになっても `sdk/kit` には移さない。置き場は Voile が `client/voile/theme.go` と各画面のファイル、Drawcia が `theme.go`・`aside.go`・`frame.go`、Velvet が `internal/look/`。
- `sdk/kit` の部品が見た目を要るときは、既定の値を持たせず `PaneLook`・`ToastLook` のように引数で受け取る。
- `sdk/md`（モジュールは `github.com/4OF-fof/patchouli/sdk/md`）は Markdown を書く・読む部品で、Voile と Velvet が使う。書体・配色・一覧の行などの見た目は `md.Look` で渡し、ノートへのリンクや埋め込みのようにアプリで違う動きは `md.Options` で渡す。
- 直したら、使っているアプリ（`sdk/kit` は Voile・Drawcia・Velvet、`sdk/md` は Voile・Velvet）をすべてビルドする。myGo の版もそろえて上げる。

## ブランチとバージョン

- 作業は `dev` に直接コミットしてよい。`dev` は保護していない。
- `master` は PR 経由でのみ更新する。`master` への PR を出せるのは `dev` と `hotfix/*` のみで、マージはマージコミットに限定する（スカッシュやリベースはしない）。
- バージョンは `core/Cargo.toml` の `[workspace.package]` の `version` で一元管理し、コア・CLI・Voile・インストーラー・プラグインのテンプレートで共通とする。スクリプトと CI は `scripts/version.mjs` で読む。hotfix 時もパッチバージョンを上げる。
- `master` への PR では `version` を `master` より上げておく。上がっていないと CI の `version` ジョブが失敗する。
- タグは `master` にマージされた際に CI が `vX.Y.Z` を自動で作成するため、手動では作成しない。`v*` タグの削除・書き換えは不可。
- hotfix を `master` にマージしたら、`master` を `dev` にマージし直す。
- ブランチ保護ルールは `.github/rulesets/*.json` に配置している。

## 配布物

- Windows のインストーラーは `node scripts/package.ts` で `core/target/package/` に作る（Go と `cargo install cargo-packager --locked` が必要）。両方入りの `patchouli_<版>_x64-setup.exe`・コアだけの `patchouli-core_…`・Voile だけの `voile_…` の 3 つができ、引数に `core` か `voile` を付けるとその 1 つだけを作る。
- 3 つとも NSIS のひな形は `core/installer/installer.nsi` で、同じフォルダに入れる。「設定 > アプリ」の登録とアンインストーラーはコアと Voile で別に持つため、入れるファイルの名前を重ねない。
- 使っているほかの作者の部品のライセンスは `scripts/licenses.ts` が集め、コアの分を `LICENSES.txt`、Voile の分を `LICENSES-Voile.txt` としてインストール先に置く。扱いを決めていないライセンスの部品が増えると止まるので、`WEIGHT` に書き足す。

## コミット

- メッセージは日本語で、変更内容のみを書く。「戻す」「退避から復元」など作業の経緯は書かない。
- 1 行目は簡潔に書く。変更点が多い場合は本文に箇条書きで記載する。

## コードの規約

- 特別な意図があって一般的でない実装を行っており、補足が必要な場合を除いてコメントは書かない。
