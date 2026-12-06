# AGENTS.md

## 進め方

- 仕様や設計は勝手に決めない。選択肢を示して決めてもらう。
- テストは依頼されたときだけ書く。
- Storybook がすでに起動していたら別のポートで立ち上げずに使い回す。別のセッションが起動したもの（`preview_start` が「Port 6006 is in use」で失敗したとき）は、`preview_start` に `url: "http://localhost:6006"` を渡して開く。
- 実際の素材ライブラリには手を出さない。画面はサンプルデータ（`app/src/dev/samples/`）で、ファイルを扱う動作は動作確認用ライブラリ（`example/dev-library/`）で確認する。

## サンプルと動作確認用ライブラリ

- 内容は `app/src/dev/samples/spec.ts` の 1 か所で定義する。画面のサンプル（`library.ts`）と `example/dev-library/` はどちらもここから生成するため、内容を変えるときは `spec.ts` を編集する。
- `example/dev-library/` は `node scripts/dev-library.ts` で生成する（`ffmpeg` と `app` の `pnpm install` が必要）。再生成するたびに上書きされるため、直接編集しない。
- 負荷検証時は `node scripts/dev-library.ts --stress` で `example/stress-library/` に大規模ライブラリを生成し、`PATCHOULI_LIBRARY` で開く。内容は `spec.ts` の `stressSpec` で定義する。
- 開発中のアプリは既定でこのライブラリと `example/dev-plugins/` のプラグイン保存先を使用する。プラグイン保存先はライブラリを再生成するたびに空にする。設定は `example/dev-settings.json`、開いていたタブとサイドバーのピンは `example/dev-state.sqlite` に保存する。
- 開発時のみ有効な環境変数：`PATCHOULI_LIBRARY`（開くライブラリ）、`PATCHOULI_PLUGIN_DIR`（プラグインの保存先）、`PATCHOULI_NO_COMMANDS`（`ffmpeg,magick` のように指定したコマンドを未検出扱いにする）、`PATCHOULI_EMBED_DIR`（AI 機能のモデルの保存先。既定は `example/dev-embed/`）、`PATCHOULI_PLUGIN_MODEL_DIR`（プラグインの `models` の保存先。既定は `example/dev-plugin-models/`）、`PATCHOULI_PLUGIN_WORK_DIR`（プラグインの作業フォルダ（`commands::work-dir`）の置き場。既定は `example/dev-plugin-work/`）。リリースビルドには含めない。
- `spec.ts` は Node が直接実行するため、型以外の import は行わない。
- ライブラリの仕様が決まったり変更されたりしたら、`spec.ts` と生成スクリプトにも反映する。

## プラグインの SDK とテンプレート

- SDK（型定義・`definePlugin`・build / zip の CLI・WIT）の元ファイルは `app/plugins/sdk/` にあり、`@patchouli/plugin` パッケージとして定義する。編集したら `node scripts/plugin-sdk.ts` で別リポジトリのテンプレートと隣に並べたプラグイン（`../patchouli-plugin/patchouli-plugin-*/patchouli/`）にコピーする。プラグインは `patchouli/` を `link:./patchouli` で依存し、`tsconfig.json` は SDK の `tsconfig.base.json` を `extends` で受け取る。コピー先は直接編集しない。
- コピーするとテンプレートの `plugin.json` の `version` が本体の版に書き換わり、push するとその版でテンプレートがリリースされる。SDK の `package.json` の `version` は WIT の版になる。
- `node scripts/plugin-sdk.ts` は、プラグインに渡す部品（`app/packages/ui/`）と動き（`app/packages/motion/`）の型の宣言も `patchouli/types/` に書き出し、各プラグインの `solid-js`・`@solidjs/web`・`@solidjs/compiler` の版を本体にそろえる。ui や motion の公開する型を変えたときも実行する。公開する型に依存先のパッケージ（`@lucide/solid`・`animejs` など）の型を出さない（プラグインの側にはない）。
- CLI は `.ts` のまま `bin` にしている。`link:` なら実体が `node_modules` の外にあるので Node が型を外して動かせる。`node_modules` の中に入れて配るときは JS にする。
- npm には公開しない。外部のプラグイン作成者は SDK を同梱した [patchouli-plugin-template](https://github.com/4OF-fof/patchouli-plugin-template) をコピーして使用する。
- プラグインのドキュメントは別リポジトリのドキュメントサイト（`../patchouli-app/patchouli-docs/`）の `docs/plugins/` にある。
- `plugin.json` の `types`（`item`・`note`・`folder`・`menu`・`hook`）とスクリプトの `screens` に書いた機能のうち、サムネイルなどの生成とライブラリの操作は権限を制限した WASM（`plugin.wasm`）、画面への描画はアプリと同じ WebView で動作する TypeScript（スクリプト、`script.js`）が処理する。スクリプトから `api.call` で WASM の `call` を呼び出せる。
- スクリプトはコア機能も外部プラグインも `script.ts` に TypeScript で実装し、`@patchouli/plugin` から import する。
- コア機能のスクリプトは `core/build.rs` が CLI でビルドしてバイナリに埋め込む。スクリプトを持つコア機能は `core/build.rs` の `UI_PLUGINS` に記載する。

## ブランチとバージョン

- 作業は `dev` に直接コミットしてよい。`dev` は保護していない。
- `master` は PR 経由でのみ更新する。`master` への PR を出せるのは `dev` と `hotfix/*` のみで、マージはマージコミットに限定する（スカッシュやリベースはしない）。
- バージョンは `app/package.json` の `version` で一元管理し、デスクトップと Web で共通とする。hotfix 時もパッチバージョンを上げる。
- `master` への PR では `version` を `master` より上げておく。上がっていないと CI の `version` ジョブが失敗する。
- タグは `master` にマージされた際に CI が `vX.Y.Z` を自動で作成するため、手動では作成しない。`v*` タグの削除・書き換えは不可。
- hotfix を `master` にマージしたら、`master` を `dev` にマージし直す。
- ブランチ保護ルールは `.github/rulesets/*.json` に配置している。

## コミット

- メッセージは日本語で、変更内容のみを書く。「戻す」「退避から復元」など作業の経緯は書かない。
- 1 行目は簡潔に書く。変更点が多い場合は本文に箇条書きで記載する。

## コードの規約

- CSS は CSS Modules（`Name.module.css`）で記述する。グローバル CSS にしてよいのは `src/index.css`・`src/styles/tokens.css` と、ライブラリのトークンの初期値（`app/packages/*/tokens.css`）のみ。
- 色・文字サイズ・間隔・角丸・影・重なりはトークンを使い、[docs/design.md](docs/design.md) の規則に従う。部品が使うものとプラグインに公開するものは `app/packages/ui/tokens.css`、動きは `app/packages/motion/tokens.css`、外郭が使うものは `app/packages/frame/tokens.css` が初期値を持つ。本体だけが使うものと、ライブラリの値の上書きは `src/styles/tokens.css` に書く。CSS を変えたら `node scripts/check-css.ts` で確かめる。
- トークンのうちプラグインに公開する分を変えたら、`docs/design.md`・ドキュメントサイトのスクリプトのページ（`../patchouli-app/patchouli-docs/docs/plugins/reference/script.md`）・SDK の `Token` 型をそろえる。
- `app/packages/` のライブラリ（外郭の `frame`、部品の `ui`、動きの `motion` など）は、あとで切り出せるように `@patchouli/<名前>` の別名で読み込む。別名は `tsconfig.app.json` の `paths` と `vite.config.ts` の `resolve.alias` にそろえて書く。ライブラリから本体のコード（`app/src/`）は参照しない。ライブラリどうしは `frame` → `ui` → `motion` の向きにだけ参照する。`frame` は Tauri を参照してよい。
- 外郭（`frame`）は窓の骨組み・窓のボタン・サイドバー・帯・タブ・ペイン分割・別ウィンドウを持つ。中身は props や slot で本体から渡す。
- 部品に窓（`HostProvider`）を渡す処理は `frame` にまとめ、窓ごとの `HostProvider` は `frame` が置く。部品と外郭への外のページの受け渡しは、本体の `src/index.tsx` が最初の描画より前に `frame` の `connect` を 1 回呼んで行う。
- コンポーネントをまたぐスタイル調整は `class` プロパティの受け渡しか CSS 変数で行う。他のコンポーネントのクラス名を外部から直接指定しない。
- 特別な意図があって一般的でない実装を行っており、補足が必要な場合を除いてコメントは書かない。
