# スクリプト（TypeScript）

スクリプトは `script.ts` に書く ES モジュールであり、アプリ本体と同じ WebView 上で画面への描画を受け持つ。`@patchouli/plugin` から型とヘルパーを import する。型定義の詳細は SDK の `index.ts` と `ops.ts` に記載されている。

```ts
import { definePlugin } from '@patchouli/plugin'

interface Csv {
  methods: { rows(args: { limit: number }): string[][] }
  settings: { header: boolean }
}

export default definePlugin<Csv>({
  mount(el, api) {
    void api.call('rows', { limit: 100 }).then((rows) => {
      el.textContent = `${rows.length} 行`
    })
    return () => el.replaceChildren()
  },
})
```

- 型引数の `methods` に WASM の `call` で呼び出せる関数、`settings` に設定のキーと値の型を指定すると `api.call` と `api.settings()` に型が付く。`page` の画面・カード・`inspect` の節では、`pages` に WASM の `page-call` の関数、`jobs` に job の名前と引数を指定すると `api.call` と `api.jobs.start` に型が付く
- `api.call(method, args?)` は `args` を JSON 文字列に変換して WASM の `call` に渡し、戻り値の文字列を JSON としてパースする（空文字列なら `undefined`）

## エクスポートするもの

`default` エクスポートに、`plugin.json` の `types` に書いた種類のプロパティを定義する。

| プロパティ             | `types`   | 内容                                                                                                         |
| ---------------------- | --------- | ------------------------------------------------------------------------------------------------------------ |
| `mount(el, api, host)` | `format`  | 詳細表示を描画する。`false` を返すと WASM の `view` の画像か、アプリ本体が読める形式ならその表示に切り替わる |
| `hover(el, api, host)` | `format`  | サムネイルにカーソルを合わせたときのホバー表示を描画する                                                     |
| `embed(el, api, host)` | `format`  | ノートへの埋め込み表示を描画する                                                                             |
| `links`                | `link`    | `{ mount?, hover?, embed? }`。URL の詳細表示・ホバー表示・埋め込み表示                                       |
| `code`                 | `note`    | 言語名 → `{ render(el, api, host), update?(el, api) }`                                                       |
| `slash`                | `note`    | ノートの `/` メニューに追加する項目の配列                                                                    |
| `screens`              | `page`・`folder` | 画面 ID → `{ label, icon?, app?, tab?, project?, folder?, mount(el, api, host) }`                     |
| `covers`               | `page`    | カード ID → `{ label, note?, multiple?, mount(el, api, host) }`                                              |
| `inspect`              | `inspect` | `{ label?, mount(el, api, host) }`。素材の詳細欄の節                                                         |

- 描画する関数はクリーンアップ関数を返せる。画面を閉じる・カーソルが離れる・要素が破棄されるときに呼ばれる
- `host` は描画領域のある窓（`Host`）を返す関数。タブを別のウィンドウに出すと返す窓が変わる。`@patchouli/ui` のポップオーバー・ダイアログ・ツールチップなどをその窓に出すには、描く根を `HostProvider` で包む（[Solid で描く](#solid-で描く)）。包まない部品はアプリ本体の窓に出る
- 描画領域の外に要素を置くときや、フォーカス・選択範囲を調べるときは、グローバルの `document` でなく `host().doc` を使う。別のウィンドウに出したタブでは `document` がアプリ本体の窓を指す
- `script.ts` から `css` という名前を export することはできない（build が `.module.css` を渡すのに使う）
- `hover` はカーソルを合わせているサムネイル 1 枚に対してのみ呼ばれるため、動画や音声の再生も可能
- `embed` の `el` はノート本文の幅になり、高さは描画内容に合わせて決まる
- 画面 ID とカード ID には英数字・ハイフン・アンダースコアのみ使用できる

## Solid で描く

描画する関数はアプリ本体と同じ Solid で書ける。JSX は `.tsx` ファイルに書き、`@solidjs/web` の `render` の戻り値をクリーンアップ関数として返す。`render` の根はアプリ本体と別なので、`@patchouli/ui` の部品を使うときは根を `HostProvider` で包み、第 3 引数の `host` を渡す。

`render` で描いた中の計算で例外が出ると本体はその根を消し、プラグインのログに残す。描く関数に渡された `el` の中の根ならその場所に表示の失敗を出す。

```tsx
// Screen.tsx
import type { Host, ScreenApi } from '@patchouli/plugin'
import { Button, HostProvider } from '@patchouli/ui'
import { createSignal, onCleanup } from 'solid-js'
import { render } from '@solidjs/web'
import styles from './Screen.module.css'

function Screen(props: { api: ScreenApi }) {
  const [items, setItems] = createSignal(props.api.libraryItems())
  onCleanup(props.api.onChange(() => setItems(props.api.libraryItems())))
  return (
    <div class={styles.root}>
      <p>素材 {items().length} 件</p>
      <Button onClick={() => props.api.toast('押しました')}>押す</Button>
    </div>
  )
}

export const mountScreen = (el: HTMLElement, api: ScreenApi, host: () => Host) =>
  render(
    () => (
      <HostProvider value={host}>
        <Screen api={api} />
      </HostProvider>
    ),
    el,
  )
```

```css
/* Screen.module.css */
.root {
  display: flex;
  gap: var(--space-8);
  align-items: center;
}
```

```ts
// script.ts
import { definePlugin } from '@patchouli/plugin'
import { mountScreen } from './Screen'

export default definePlugin({
  screens: { main: { label: '一覧', mount: mountScreen } },
})
```

次のモジュールは build がアプリ本体の読み込んだものへの参照に書き換えるので、本体の画面と同じ Solid の実体で動く。

| モジュール          | 内容                                                                |
| ------------------- | ------------------------------------------------------------------- |
| `solid-js`          | シグナル・`For`・`Show` などの Solid の本体                         |
| `@solidjs/web`      | `render` と、変換した JSX が使う DOM の関数                         |
| `@patchouli/ui`     | ボタン・メニュー・ダイアログ・入力欄など、本体の画面と同じ部品      |
| `@patchouli/motion` | FLIP・`Presence` など、本体の画面と同じ動き                         |

- `.tsx`・`.jsx` は build が `@solidjs/compiler` で Solid の JSX として変換する
- サブパス（`solid-js/internal` など）と `@solidjs/signals` を import すると build がエラーになる
- 型チェックとビルドには `package.json` の `devDependencies` に `solid-js`・`@solidjs/web`（アプリ本体と同じ版）と `@solidjs/compiler` を入れ、`tsconfig.json` に `"jsx": "preserve"` と `"jsxImportSource": "@solidjs/web"` を指定する
- `@patchouli/ui` と `@patchouli/motion` の型の宣言は SDK の `patchouli/types/` にある。`tsconfig.json` の `paths` で `@patchouli/ui` を `./patchouli/types/ui/index.d.ts`、`@patchouli/motion` を `./patchouli/types/motion/index.d.ts` に向ける
- テンプレート（patchouli-plugin-template）には、ここまでの設定と次の節の設定が入っている

### 独自のスタイル

部品にない見た目は CSS Modules（`Name.module.css`）に書き、`import styles from './Name.module.css'` で読み込んで `class={styles.root}` のように使う。Solid を使わないスクリプトでも同じように読み込める。

- build はクラス名を、プラグイン ID とファイル名を頭に付けた名前（`sample_Card_root` など）にして、ほかのプラグインやアプリ本体と重ならないようにする。`composes` と `:global(...)` も使える
- CSS は `script.js` に入り、アプリ本体がスクリプトを読み込むときにアプリの画面に入れる。別のウィンドウに出したタブにも効き、`@patchouli/ui` のポップオーバーのように描画領域の外に出る要素にも効く
- 描画領域の外にも効くため、要素のセレクタ（`button` など）や `:global(...)` で書いたものはアプリ本体の画面にも効く。クラスで書く
- 部品の `class` プロパティに渡したクラスは、部品のクラスより後に読み込まれるため、同じ詳細度なら部品の見た目を上書きできる
- 素の `.css`（`.module.css` でないもの）を import すると build がエラーになる
- プラグインを読み直すと前の CSS は外れる。読み直す前から開いている画面の分は、その画面を閉じるまで残る
- 型の宣言は SDK の `patchouli/css.d.ts` にある。`tsconfig.json` の `include` に `"patchouli/css.d.ts"` を足す

## 共通の API

どの API にもライブラリの操作（[ライブラリの操作](#ライブラリの操作)）と次のメソッドがある。

| メソッド                     | 内容                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| `settings()`・`setSetting()` | プラグイン設定の取得・更新。`secret` の値も含む                                                      |
| `getData()`・`setData()`     | ライブラリごとに保存されるプラグイン固有データの取得・更新（WASM の `get-data`・`set-data` と共通）。`setData` の値を省略すると削除される |

`getData`・`setData` のデータは設定と一緒に 1 つの JSON ファイル（`.patchouli/plugins/<id>.json`）に保存され、`setData` のたびにファイル全体を書き直す。画像の data URL のような大きな値を置くと、書き込みのたびに重くなる。

## format

`mount`・`hover`・`embed` には素材 1 件に対する `Api` が渡される。

| プロパティ・メソッド   | 内容                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| `item`                 | `{ id, name, ext, url? }`。`url` は実ファイルの URL で、`fetch` や `img`・`video` の `src` に使用可能   |
| `read(offset, length)` | ファイル内容を `Uint8Array` で読み取る。1 回につき最大 16 MB                                            |
| `call(method, args?)`  | 同じプラグインの WASM の `call` を呼び出す                                                              |
| `plugin(id).call(...)` | `dependencies` の `plugins` に指定した依存プラグインの WASM の `call` を呼び出す。対象が有効かつ最小バージョンを満たす場合のみ |

## links

`links` の各関数には URL 用の `LinkApi` が渡される。サムネイル・詳細欄・AI 解析の区間は WASM の `link-thumbnail`・`link-details`・`link-excerpt` が作る。

| プロパティ・メソッド | 内容                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `url`                | 対象の URL                                                                                                                                 |
| `fetch(url, init?)`  | アプリ本体経由で HTTP リクエストを送り、`{ status, url, type?, headers, body }` を返す。CORS の制限を受けない。`plugin.json` の `fetch` に指定したホストのみ、最大 16 MB |

`fetch` の `init` は `{ method?, headers?, body?, timeout? }`。`method` は `GET`（既定）・`POST`・`PUT`・`PATCH`・`DELETE` のいずれかで、`GET` では `body` を送れない。`timeout` は送信開始から受信完了までの時間の上限（ミリ秒）。省略時は 20 秒で、10 分を超える値は 10 分として扱う。

`embed` はショートカットファイル（`.url`）をノートに埋め込んだ場合と、URL を直接ノートに埋め込んだ場合の両方で使われる。

## code

コードブロックの `render(el, api)` と `update(el, api)` には `CodeApi` が渡される。`el` の幅は本文の幅になり、高さは描画内容に合わせて決まる。`el` 内のクリックやキー入力はノートエディタ側には伝播しない。

| プロパティ・メソッド | 内容                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `lang`               | ```` ``` ```` の直後に指定された言語名（小文字）                                                 |
| `source`             | コードブロックの中身（囲みの ```` ``` ```` の行を除く）                                          |
| `setSource(source)`  | コードブロックの中身を書き換える                                                                 |
| `wasm()`             | 同じプラグインの WASM の `render` を現在の `source` で呼び出し、`{ svg }` または `{ png }` を返す |
| `fetch(url, init?)`  | `LinkApi` と同じ                                                                                 |

`update` はコードブロックの内容が変わるたび（エディタでの編集時および `setSource` 呼び出し後）に呼ばれる。`update` を省略した場合は、`render` が返したクリーンアップ関数を実行してから再度 `render` が呼ばれる。

### slash

| キー     | 内容                                                                                                        |
| -------- | ----------------------------------------------------------------------------------------------------------- |
| `label`  | メニューに表示する名前                                                                                      |
| `icon`   | アイコンの名前（`IconKey`）。`plugin.json` の `icons` の名前か、アプリ本体のアイコン名（`codeBlock`・`diagram` など）。省略時はプラグイン自体のアイコン（`plugin.json` の `icon`） |
| `keys`   | `/` メニューの絞り込みで名前のほかに一致させる検索語。空白区切りで指定する                                  |
| `insert` | 挿入するテキスト。カーソル行が空ならその行に、文字があれば次の段落として挿入し、`$0` の位置にカーソルを置く |

## screens

| キー    | 内容                                                                                |
| ------- | ----------------------------------------------------------------------------------- |
| `label` | アプリのツールチップやタブに表示する名前                                            |
| `icon`  | アイコンの名前（`IconKey`）。`plugin.json` の `icons` の名前か、アプリ本体のアイコン名（`home`・`grid` など）。省略時はプラグイン自体のアイコン（`plugin.json` の `icon`） |
| `app`   | アプリ・コマンド・起動時に開くアプリの選択肢に表示するか。既定は `true`             |
| `tab`   | タブで開けるか。既定は `true`                                                       |
| `project` | コレクションのページで、プロジェクトの右クリックメニューに出す項目名。選ぶとこの画面を開き、`api.project()` でプロジェクトを受け取る |
| `folder` | 開く拡張フォルダの種類の名前（`plugin.json` の `folder` の `handles`）。拡張フォルダを開くとこの画面が開き、`api.folder()` で拡張フォルダを受け取る。`label`・`icon` は種類の表示名とアイコンにもなる。指定した画面の `app` の既定は `false` |

アプリはサイドバー上段に「すべて」「コレクション」「タグ」と並ぶアイコンで、選んだ画面は「すべて」などと同じく画面を 1 つだけ持つ。`app` が `false` の画面は WASM の `run-menu` の結果（`screen`）か `api.openScreen`、または `project` を指定したプロジェクトの右クリックメニューから開く。

`run-menu` の結果や `api.openScreen` から開いた画面は、`tab` が `true` ならタブとして開く。`tab` が `false` なら、アプリから選んだときと同じ 1 つだけの画面を作り直して出し、`newTab`・`peek` の指定は無視する。状態を 1 つだけ持つ画面のように、複数を同時に開くと困る画面に使う。

画面の `mount(el, api)` に渡される `el` は画面全体の領域を持ち、溢れた内容はスクロール可能になる。`api` は `ScreenApi`。

| プロパティ・メソッド                            | 内容                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------ |
| `targets()`                                     | 右クリックメニューから開いた際に選択されていた項目の配列。それ以外の経路では空 |
| `project()`                                     | プロジェクトの右クリックメニューから開いた際のプロジェクトの `{ id, name }`。それ以外の経路では `undefined` |
| `state()`                                       | `api.openScreen` の `state` で渡された値。渡されていなければ `undefined` |
| `folder()`                                      | 拡張フォルダを開いた際の `{ id, name, type, mtime, assets, cover }`。それ以外の経路では `undefined` |
| `onFolderChange(fn)`                            | 開いた拡張フォルダの中のファイルがアプリの外で変わったときに呼ばれるリスナーを登録する。戻り値の関数で解除する |
| `onFoldersChange(fn)`                           | 拡張フォルダの一覧が変わったとき（作成・名前の変更・削除・表紙・中の変化）に呼ばれるリスナーを登録する。種類は問わない。`folders.list` で読み直す。戻り値の関数で解除する |
| `libraryItems()`・`item(id)`                    | ライブラリ内の全項目・指定 ID の項目を取得                                     |
| `onChange(fn)`                                  | 項目の追加・変更・削除時に呼ばれるリスナーを登録する。戻り値の関数で解除する   |
| `open(id)`・`openTag(tag)`・`openProject(id)`・`openGroup(id)` | 項目・タグ・プロジェクト・グループを開く。プロジェクトとグループは ID で指す。`{ newTab: true }` で新しいタブ、`{ peek: true }` で重ねて表示（Peek）で開く |
| `band.meta`・`band.tools`                       | 画面の上の帯に置く要素の入れ物。`meta` は画面の名前の横、`tools` は右端。帯のない所では表示されない |
| `side`                                          | サイドバーの「画面ごとの表示」に置く要素の入れ物。子の要素があるあいだだけ選べ、ないときはタブの一覧を出す。縦に伸びる列なので、長い中身は自分でスクロールさせる。サイドバーのない所では表示されない |
| `call`・`jobs`・`models`・`openScreen`・`openFolder`・`inspection`・`toast`・`pickItems`      | [page の WASM と画面](#page-の-wasm-と画面)                                    |

`libraryItems()` が返す項目には、所属するプロジェクトとグループの `{ id, name }`（`project`・`group`。所属がなければ `null`）、ノートの本文の先頭（`excerpt`）とリンク先の ID（`links`）が含まれる。本文は `api.notes.read` で読む。ノートの本文内では他項目へのリンクを `[名前](patchouli:<id>)`、埋め込みを `![名前](patchouli:<id>)` と記述する。

`libraryItems()`・`item(id)` はアプリ本体のシグナルを読むため、Solid の計算や JSX の中で呼ぶとライブラリが変わるたびに計算し直す。追わない場合は `untrack` の中で呼ぶ。

## covers

プロジェクトの概要欄に置くカード。

| キー       | 内容                                                       |
| ---------- | ---------------------------------------------------------- |
| `label`    | カードの見出しと「セクションを追加」メニューに表示する名前 |
| `note`     | 「セクションを追加」メニューで名前の下に表示する補足説明   |
| `multiple` | 1 つの概要欄に複数配置できるか。既定は `false`             |

概要カードの `mount(el, api)` にはカード 1 枚ごとの `CoverApi` が渡される。`el` の幅は概要欄の幅になり、高さは描画内容に合わせて決まる。

| プロパティ・メソッド        | 内容                                                                                           |
| --------------------------- | ---------------------------------------------------------------------------------------------- |
| `project`                   | カードを置いたプロジェクトの `{ id, name }`                                                    |
| `id`                        | カードの ID。同じ種類のカードを複数配置した際の識別に使える                                    |
| `value`・`setValue(value?)` | カードに保存された JSON 値の取得・更新。引数なしで呼ぶと削除される。カード削除時にも消去される |
| `editing`・`onEditing(fn)`  | 「概要を編集」モード中かどうか。`onEditing` は編集モードの開始・終了時に呼ばれる               |
| `projectItems()`            | プロジェクトの全項目（サブフォルダ内を含む）                                                   |
| `onChange(fn)`              | 対象項目またはカードの保存値が変更されたときに呼ばれる                                         |
| `onFoldersChange(fn)`       | 拡張フォルダの一覧が変わったとき（作成・名前の変更・削除・表紙・中の変化）に呼ばれる。種類は問わない。`folders.list` で読み直す |
| `open(id)`・`openTag(tag)`  | 項目やタグを開く。`{ newTab: true }` で新しいタブ、`{ peek: true }` で重ねて表示（Peek）で開く |
| `call`・`jobs`・`models`・`openScreen`・`openFolder`・`inspection`・`toast`・`pickItems` | [page の WASM と画面](#page-の-wasm-と画面)                                     |

`onEditing`・`onChange`・`onFoldersChange` は戻り値の関数でリスナーを解除する。

## page の WASM と画面

画面・カード・`inspect` の節の API には次のメソッドがある。`call` と `jobs` を使うには `plugin.json` の `page` が必要。

| メソッド                         | 内容                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `call(method, args?)`            | WASM の `page-call` を呼び出す。引数と戻り値の扱いは `format` の `call` と同じ                         |
| `jobs.start(name, args?, place?, opts?)` | WASM の `job` を列の待ち行列に入れ、job の ID を返す。job で追加した素材とノートは `place`（プロジェクトとグループの ID を持つ `{ project?, group? }`、省略時は所属なし）に置く。`opts.lane` で列を、`opts.items` で WASM に渡す項目の ID を指定する（後述） |
| `jobs.stop(id)`                  | 待っている job は取り消し、動いている job は中止する                                                   |
| `jobs.list()`・`jobs.onChange(fn)` | このプラグインの job の一覧（古い順。終わったものは列ごとに新しい 20 件まで）と、状態が変わったときに呼ばれるリスナー |
| `models.state()`・`models.onChange(fn)` | `plugin.json` の `models` の状態（後述）と、状態が変わったときに呼ばれるリスナー。ダウンロード中は進み具合が変わるたびに呼ばれる |
| `models.download()`・`models.cancel()` | `models` のうちないものをダウンロードする・止める。`download` は終わると解決し、失敗したときと `cancel` で止めたときは reject する。止めたものは次は続きから読む |
| `openScreen(id, opts?)`          | このプラグインの画面を開く。`targets` に項目の ID を、`state` に JSON の値を渡すと、画面の `api.targets()`・`api.state()` で受け取れる。`state` は開いているタブと一緒に保存される。`{ newTab: true }` で新しいタブ、`{ peek: true }` で重ねて表示（Peek）で開く |
| `openFolder(id, opts?)`          | 拡張フォルダのページを開く。`id` は `folders.list` の `id`。`{ newTab: true }` で新しいタブ、`{ peek: true }` で重ねて表示（Peek）で開く |
| `inspection(id)`                 | このプラグインの WASM の `inspect` が項目について返した `{ rows, data? }`。返していなければ `undefined` |
| `toast(message, opts?)`          | アプリ本体の通知を表示する。`opts` は `{ level?, action? }`。`level` は `info`（既定）・`success`・`warning`・`error` で、色とアイコンが変わる。`info`・`success` は 4 秒後に自動で閉じ、`warning`・`error` は閉じるボタンを押すまで表示される。`action`（`{ label, run }`）を渡すと通知にボタンが付き、押すと `run` を呼んで閉じる |
| `pickItems(opts?)`               | アプリ本体の素材選びのパレットを開き、選んだ素材の ID を選んだ順に配列で返す。閉じたときは空配列。`exts` で拡張子を絞り、`title` は入力欄に表示する。`multiple` が `true` なら複数を選べる（クリックと Enter で選択を切り替え、Ctrl Enter かパレットの下の「N 件を選択」で決める） |

job はプラグインの列ごとに 1 つずつ順に動き、列どうしは同時に動く。たとえば時間のかかる生成を既定の列で動かしながら、短い job を `jobs.start('prompt', args, place, { lane: 'llm' })` で別の列に入れると、生成を待たずに動く。

- 列の名前は英数字と `-`・`_` で 32 文字まで、先頭は英数字。`lane` を省略すると既定の列に入る
- 待っているか動いている job を持てる列は、既定の列を含めて 4 つまで。5 つ目の列に入れようとすると `jobs.start` は失敗する
- サイドバーには列ごとに 1 行表示され、中止ボタンはその列の動いている job を止める（待っている job は残る）。動いている job がなければ、待っている先頭の job を取り消す
- 列どうしはプラグインのデータと WASM が起動したコマンドを共有する（[wasm.md](wasm.md#page-call-と-job)）
- `opts.items` に素材やノートの ID を渡すと、WASM は `task::targets` でファイルとして受け取り、`host::read` で読める（`plugin.json` の `permissions` に素材は `read.asset`、ノートは `read.note` が要る）。存在しない ID があると `jobs.start` は失敗する

`jobs.list()` が返す job は次のプロパティを持つ。

| プロパティ | 内容                                                                     |
| ---------- | ------------------------------------------------------------------------ |
| `id`・`name` | job の ID と、`jobs.start` に渡した名前                                |
| `lane`     | `jobs.start` に渡した列の名前。既定の列の job にはない                   |
| `state`    | `waiting`・`running`・`done`・`failed`・`stopped` のいずれか             |
| `value`・`text` | WASM の `task::progress` で渡した進み具合（0〜1）と文               |
| `preview`  | WASM の `task::progress` で渡した途中の画像の data URL。動いているあいだだけ持つ |
| `result`・`error` | WASM の `run` が返した文とエラー                                  |
| `items`    | job の中で追加した項目の ID                                              |

`models.state()` は次のプロパティを返す。`models` の書き方は [manifest.md](manifest.md#models) を参照。

| プロパティ    | 内容                                                                              |
| ------------- | --------------------------------------------------------------------------------- |
| `files`       | `models` のファイルごとの `{ name, size, installed }`                             |
| `need`        | これからダウンロードするバイト数。途中まで読んだ分を引く。`0` ならすべてそろっている |
| `downloading` | ダウンロード中か                                                                  |
| `progress`    | ダウンロード中の、いま読んでいるファイルの `{ file, done, total }`（バイト数）     |

## inspect

素材の詳細欄の節を描画する。

| キー    | 内容                                         |
| ------- | -------------------------------------------- |
| `label` | 節の見出し。省略時はプラグインの名前         |

`mount(el, api)` は WASM の `inspect` が `inspection` を返した素材で呼ばれ、素材 1 件に対する `InspectApi` が渡される。`el` の幅は詳細欄の幅になり、高さは描画内容に合わせて決まる。

| プロパティ・メソッド          | 内容                                                                  |
| ----------------------------- | --------------------------------------------------------------------- |
| `item`                        | `{ id, name, ext, url? }`                                             |
| `rows`・`data`                | WASM の `inspect` が返した `rows` と `data`                           |
| `call`・`jobs`・`models`・`openScreen`・`openFolder`・`inspection`・`toast`・`pickItems` | [page の WASM と画面](#page-の-wasm-と画面)              |

## ライブラリの操作

名前と引数は CLI の JSON-RPC と同じで、`api.items.list({ tags: ['資料'] })` のように呼ぶ。書き換えた結果は、操作が終わったあとに画面の API の `libraryItems()` と `onChange` に反映される。

- プロジェクトとグループは ID で指す（引数の `project`・`group`）。返す項目とグループの所属（`project`・`group`・`parent`）は `{ id, name }` で、所属がなければ `null`
- ID は `projects.list` で調べる。名前を変えても変わらない

| 操作                                                                  | 内容                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `library.info()`                                                      | 開いているライブラリの場所と件数                                                     |
| `items.list(p?)`・`items.get({ id })`                                 | 項目の一覧（更新順。`query`・`tags`・`project`・`group`・`type`・`exts` で絞り込む。`project` が空文字列なら所属なし）と取得 |
| `items.import`・`items.importUrl`・`items.addLink`・`items.importData` | ファイル・URL のファイル・ショートカット・Base64 のデータの取り込み                  |
| `items.replace({ id, data })`                                         | 素材のファイル内容の置き換え                                                         |
| `items.update`・`items.setTags`・`items.rename`・`items.move`          | タグ・別名・メモ・URL・名前・所属の変更                                              |
| `items.delete({ id })`                                                | ごみ箱に移動                                                                         |
| `notes.read`・`notes.create`・`notes.write`・`notes.append`           | ノートの本文の読み取り・作成・書き換え・追記                                         |
| `tags.list()`・`tags.rename({ from, to })`                            | タグの一覧と名前の変更                                                               |
| `projects.list()`・`projects.create({ name })`・`projects.rename({ id, name })`・`projects.delete({ id })` | プロジェクトとグループの一覧・プロジェクトの作成（`{ id, name }` を返す）・名前の変更・削除。中を素材として扱う拡張フォルダも、同じ ID のプロジェクトとして `type` 付きで並ぶ |
| `groups.create(p)`                                                    | グループの作成                                                                       |
| `folders.list`・`folders.create`・`folders.rename`・`folders.delete`   | 拡張フォルダの一覧（`type` で絞り込む。表紙 `cover` も返す）・作成（`type`・`name`。名前が重なったら番号を付ける。`{ id, name, assets }` を返す）・名前の変更・削除（フォルダと `.meta` をごみ箱へ）。`type` を指定すればほかのプラグインの種類も扱える。`folders.*` はスクリプトからだけ使える |
| `folders.files`・`folders.read`・`folders.readText`・`folders.write`・`folders.remove` | 拡張フォルダの中のファイルの一覧・読み取り（Base64・文字列）・書き込み（`data` か `text`。途中のフォルダは作る）・削除。パスは `/` 区切り。中を素材として扱う拡張フォルダ（`assets` が `true`）では使えない |
| `folders.setCover({ id, image?, text? })`                              | コレクションのページのカードの表紙。`image` は中の画像のパス、`text` は説明 1 行。書いた表紙は `folders.list` の `cover` で読める |
| `search.content({ query, limit? })`・`search.embed({ text })`         | AI 検索と文のベクトル化。AI 機能が有効なときのみ使用できる                           |
| `export.clipboard({ text })`・`export.file({ name, data })`           | クリップボードへのコピーと、保存先をユーザーに選ばせるファイルの書き出し             |
| `app.show(p?)`・`app.quit()`                                          | ウィンドウの表示（`id` を指定するとその項目を開く）とアプリの終了                    |

## スタイルと UI 要素

- 下の表のアプリ本体の CSS 変数を利用できる。`@patchouli/ui` の部品もこの変数で描かれる。SDK の `Token` 型も同じ一覧で、表にない変数は予告なく変わる。独自スタイルは CSS Modules で書く（[独自のスタイル](#独自のスタイル)）
- `mount`・`embed`・`screens`・`code`・`covers`・`inspect` の描画領域内では、標準の `button`・`input`・`select`・`textarea` にアプリ本体と統一されたスタイルが適用される（プラグイン側の CSS で上書き可能）
- `select` 要素をクリックするとアプリ本体のカスタムドロップダウンが開く。選択時は標準の `select` と同様に `value` が更新され、`input` イベントと `change` イベントが発火する
- `data-tip` 属性を付けた要素にはアプリ本体のツールチップが表示される
- スクロールする要素には、アプリ本体が内容に重ねる細いスクロールバーが表示される。横に流す画像の列のように表示しない要素には `data-scrollbar="none"` 属性を付ける

| 種類     | CSS 変数                                                                          |
| -------- | --------------------------------------------------------------------------------- |
| 面       | `--paper`（背景）・`--card`（カード・入力欄）・`--side`（サイドバー・コードの面） |
| 文字     | 濃い順に `--ink`・`--ink-2`・`--ink-3`・`--muted`・`--faint`・`--disabled`         |
| 線       | `--line`（区切り）・`--line-strong`（枠）                                         |
| 色       | `--accent`・`--accent-soft`・`--accent-ink`・`--danger`・`--ok`・`--hover`         |
| 影       | `--shadow-popover`（メニュー・ポップオーバー）・`--shadow-dialog`（ダイアログ）・`--scrim`（モーダルの後ろの暗幕） |
| 角丸     | `--radius-sm`・`--radius-md`・`--radius-lg`・`--radius-full`                      |
| 間隔     | `--space-2`・`-4`・`-6`・`-8`・`-12`・`-16`・`-24`・`-32`・`-48`                  |
| 高さ     | `--h-sm`（24px。札・キー・小さなボタン）・`--h-md`（30px。ボタン・入力欄）         |
| フォント | `--fs-tiny`・`-meta`・`-control`・`-body`・`-title`・`-name`・`-display`・`--f-sans`・`--f-mono` |
| コード   | `--base00`〜`--base0f`                                                            |
| 動き     | `--dur-fast`（ホバーと色の変化）・`--dur`（開閉と移動）・`--ease`（動き全般）     |
