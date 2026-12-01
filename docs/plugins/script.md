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

- 型引数の `methods` に WASM の `call` で呼び出せる関数、`settings` に設定のキーと値の型を指定すると `api.call` と `api.settings()` に型が付く。`page` の画面・`inspect` の節では、`jobs` に job の名前と引数を指定すると `api.jobs.start` にも型が付く
- `api.call(method, args?)` は `args` を JSON 文字列に変換して WASM の `call` に渡し、戻り値の文字列を JSON としてパースする（空文字列なら `undefined`）。素材の画面からは開いている素材が WASM の `targets` に渡る

## エクスポートするもの

`default` エクスポートに、`plugin.json` の `types` に書いた種類のプロパティを定義する。

| プロパティ             | `types`   | 内容                                                                                                         |
| ---------------------- | --------- | ------------------------------------------------------------------------------------------------------------ |
| `mount(el, api, host)` | `format`・`folder` | 詳細表示を描画する。`false` を返すと WASM の `view` の画像か、アプリ本体が読める形式ならその表示に切り替わる。フォルダの素材は中のファイルの一覧、拡張フォルダは素材の一覧になる |
| `thumb(el, api, host)` | `format`・`folder` | 一覧のカードのサムネイルを描画する。WASM の `thumbnail` の画像より優先し、フォルダの素材のカードでは表紙の部分を描く。`false` を返すと WASM の `thumbnail` の画像に切り替わる |
| `hover(el, api, host)` | `format`  | サムネイルにカーソルを合わせたときのホバー表示を描画する                                                     |
| `embed(el, api, host)` | `format`  | ノートへの埋め込み表示を描画する                                                                             |
| `links`                | `link`    | `{ mount?, hover?, embed? }`。URL の詳細表示・ホバー表示・埋め込み表示                                       |
| `code`                 | `note`    | 言語名 → `{ render(el, api, host), update?(el, api) }`                                                       |
| `slash`                | `note`    | ノートの `/` メニューに追加する項目の配列                                                                    |
| `screens`              | `page`    | 画面 ID → `{ label, icon?, app?, tab?, folderMenu?, mount(el, api, host) }`                              |
| `kinds`                | `folder`  | 種類の名前 → `{ label, icon? }`。フォルダの素材と拡張フォルダの種類の表示名とアイコン。書いた順に作成メニューとフォルダのページに並ぶ。書いていない種類は種類の名前で後ろに並ぶ。`icon` の省略時はプラグイン自体のアイコン |
| `inspect`              | `inspect` | `{ label?, mount(el, api, host) }`。素材の詳細欄の節                                                         |

- 描画する関数はクリーンアップ関数を返せる。画面を閉じる・カーソルが離れる・要素が破棄されるときに呼ばれる
- `mount`・`thumb` は Promise を返してもよい。`false` になる Promise も `false` と同じく「扱わない」になる
- `host` は描画領域のある窓（`Host`）を返す関数。タブを別のウィンドウに出すと返す窓が変わる。`@patchouli/ui` のポップオーバー・ダイアログ・ツールチップなどをその窓に出すには、描く根を `HostProvider` で包む（[Solid で描く](#solid-で描く)）。包まない部品はアプリ本体の窓に出る
- 描画領域の外に要素を置くときや、フォーカス・選択範囲を調べるときは、グローバルの `document` でなく `host().doc` を使う。別のウィンドウに出したタブでは `document` がアプリ本体の窓を指す
- `script.ts` から `css`・`sdk` という名前を export することはできない（build が `.module.css` と SDK のバージョンを渡すのに使う）。export すると build が失敗する
- `thumb` は「すべて」・フォルダの中・タグ・検索結果・フォルダのページのカードで呼ばれる。詳細欄やノートの埋め込みなどの小さなサムネイルは WASM の `thumbnail` の画像のまま。カードはボタンなので操作できる要素は置かない。素材が変わると、クリーンアップ関数を呼んでから描き直す
- `hover` はカーソルを合わせているサムネイル 1 枚に対してのみ呼ばれるため、動画や音声の再生も可能
- `embed` の `el` はノート本文の幅になり、高さは描画内容に合わせて決まる
- 画面 ID には英数字・ハイフン・アンダースコアのみ使用できる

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
  onCleanup(props.api.onItemsChange(() => setItems(props.api.libraryItems())))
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

`mount`・`thumb`・`hover`・`embed` には素材 1 件に対する `Api` が渡される。

| プロパティ・メソッド   | 内容                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| `item`                 | `{ id, name, ext, url? }`。`url` は実ファイルの URL で、`fetch` や `img`・`video` の `src` に使用可能。フォルダの素材には `url` がなく、`ext` は種類（`<プラグイン ID>/<名前>`） |
| `read(offset, length)` | ファイル内容を `Uint8Array` で読み取る。1 回につき最大 16 MB。フォルダの素材の中は `items.readFile` などで読む |
| `call(method, args?)`  | 同じプラグインの WASM の `call` を呼び出す                                                              |
| `plugin(id).call(...)` | `dependencies` の `plugins` に指定した依存プラグインの WASM の `call` を呼び出す。対象が有効かつ最小バージョンを満たす場合のみ |
| `page`                 | フォルダの素材と拡張フォルダの `mount` でだけある。[page の WASM と画面](#page-の-wasm-と画面)のメソッドと、画面の API と同じ `libraryItems()`・`findItem(id)`・`onItemsChange(fn)`・`open(id)`・`openTag(tag)` を持つ。`call` と `jobs` には `plugin.json` の `page` が要る |

## folder

フォルダの素材の `mount` には `format` と同じ `Api` が渡される。拡張フォルダの `mount` の `el` は画面全体の領域を持ち、`api` には `page` と次の `folder` がある。`api.item` は開いた拡張フォルダで、`read` と `call` は使えない（WASM は `page.call` で呼ぶ）。

| プロパティ・メソッド          | 内容                                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------- |
| `folder.info()`               | 開いた拡張フォルダの `{ id, name, type, parent, count }`（`folders.list` と同じ形）。名前を変えると新しい名前になる |
| `folder.state`                | `openFolder` の `state` で渡された値。開いているタブと一緒に保存され、アプリを開き直しても渡される |
| `folder.onFoldersChange(fn)`  | 画面の API の `onFoldersChange` と同じ                                                            |
| `folder.band`・`folder.list`  | 画面の API の `band`・`list` と同じ（[screens](#screens)）                                       |

## links

`links` の各関数には URL 用の `LinkApi` が渡される。サムネイル・詳細欄・AI 解析の区間は WASM の `link-thumbnail`・`link-details`・`link-excerpt` が作る。

| プロパティ・メソッド | 内容                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `url`                | 対象の URL                                                                                                                                 |
| `fetch(url, init?)`  | アプリ本体経由で HTTP リクエストを送り、`{ status, url, type?, headers, body }` を返す。CORS の制限を受けない。`plugin.json` の `fetch` に指定したホストのみ、最大 16 MB |

`fetch` の戻り値の `url` はリダイレクト後の URL、`type` は Content-Type、`body` は `Uint8Array`。`headers` の名前は小文字で、同じ名前が複数あれば「, 」でつなぐ。`init` は `{ method?, headers?, body?, timeout? }`。`method` は `GET`（既定）・`POST`・`PUT`・`PATCH`・`DELETE` のいずれかで、`GET` では `body` を送れない。`timeout` は送信開始から受信完了までの時間の上限（ミリ秒）。省略時は 20 秒で、10 分を超える値は 10 分として扱う。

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
| `folderMenu` | フォルダの右クリックメニューに出す項目名。どのフォルダにも出し、選ぶとこの画面を開いて `api.entry().folder` でそのフォルダを受け取る |

アプリはサイドバー上段に「すべて」「フォルダ」「タグ」と並ぶアイコンで、選んだ画面は「すべて」などと同じく画面を 1 つだけ持つ。`app` が `false` の画面は WASM の `run-menu` の結果（`screen`）か `api.openScreen`、または `folderMenu` を指定したときはフォルダの右クリックメニューから開く。

`run-menu` の結果や `api.openScreen` から開いた画面は、`tab` が `true` ならタブとして開く。`tab` が `false` なら、アプリから選んだときと同じ 1 つだけの画面を作り直して出し、`newTab`・`peek` の指定は無視する。状態を 1 つだけ持つ画面のように、複数を同時に開くと困る画面に使う。

画面の `mount(el, api)` に渡される `el` は画面全体の領域を持ち、溢れた内容はスクロール可能になる。`api` は `ScreenApi`。

| プロパティ・メソッド                            | 内容                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------ |
| `entry()`                                       | 画面を開いた経路と渡された値の `{ from, items, folder?, state? }`（下記）       |
| `onFoldersChange(fn)`                           | フォルダの一覧が変わったとき（作成・名前の変更・削除）に呼ばれるリスナーを登録する。種類は問わない。`folders.list` で読み直す。戻り値の関数で解除する |
| `libraryItems()`・`findItem(id)`                | ライブラリ内の全項目・指定 ID の項目を取得                                     |
| `onItemsChange(fn)`                             | 項目の追加・変更・削除時に呼ばれるリスナーを登録する。戻り値の関数で解除する   |
| `open(id)`・`openTag(tag)`                      | 項目・タグを開く。`{ newTab: true }` で新しいタブ、`{ peek: true }` で重ねて表示（Peek）で開く。両方を指定すると `peek` を優先する。フォルダは `openFolder` で開く |
| `band.meta`・`band.tools`                       | 画面の上の帯に置く要素の入れ物。`meta` は画面の名前の横、`tools` は右端。帯のない所では表示されない |
| `list.el`・`list.show(p)`                       | 本体が描く素材の一覧。`el` を画面に置いて `show` を呼ぶと、`p` の `{ folder?, deep?, tags?, exts? }` で絞った素材を本体の一覧と同じカードで並べる。`folder` を指定すると中のフォルダのカードも並ぶ。`show` を呼ぶと帯に表示・並べ替え・絞り込みの操作が出る。`el` は中でスクロールするので、高さは置いた先で決める |
| `call`・`jobs`・`models`・`openScreen`・`openFolder`・`inspection`・`toast`・`pickItems`      | [page の WASM と画面](#page-の-wasm-と画面)                                    |

`libraryItems()`・`findItem(id)`・`entry().items` が返す項目（`LibraryItem`）：

| プロパティ | 内容                                                                                                 |
| ---------- | ---------------------------------------------------------------------------------------------------- |
| `id`・`name` | ID と名前                                                                                          |
| `note`     | ノートなら `true`、素材なら `false`                                                                  |
| `ext`      | 拡張子（小文字）。フォルダの素材は種類（`<プラグイン ID>/<名前>`）                                   |
| `folder`   | 入っているいちばん内側のフォルダの `{ id, name, path }`。`path` は外側からの名前を「 / 」でつないだもの。ライブラリの直下なら `null` |
| `tags`     | タグ                                                                                                 |
| `meta`     | `{ memo, url? }`。メモと、取得元のページなどの URL                                                   |
| `mtime`    | 更新日時（ミリ秒）                                                                                   |
| `pinned`   | ピン留めしているか                                                                                   |
| `ratio`    | 縦横比（幅 / 高さ）                                                                                  |
| `thumb`    | サムネイルの URL。まだ作っていなければない                                                           |
| `url`      | 実ファイルの URL。ノートにはない                                                                     |
| `excerpt`  | ノートの本文を平文にした先頭（400 文字まで）。本文は `api.notes.read` で読む                         |
| `links`    | ノートの本文にあるリンクと埋め込みのリンク先の ID                                                    |

ノートの本文内では他項目へのリンクを `[名前](patchouli:<id>)`、埋め込みを `![名前](patchouli:<id>)` と記述する。

`libraryItems()`・`findItem(id)`・`entry()` はアプリ本体のシグナルを読むため、Solid の計算や JSX の中で呼ぶとライブラリが変わるたびに計算し直す。追わない場合は `untrack` の中で呼ぶ。

`entry()` が返すもの：

| キー     | 内容                                                                                                                                         |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `from`   | 開いた経路。`app`（サイドバー・コマンド・起動時）、`menu`（右クリックメニュー）、`screen`（`openScreen`） |
| `items`  | 右クリックメニューで選んでいた項目か、`openScreen` の `items` で渡された項目。ないときは空配列                                                |
| `folder` | 右クリックメニューを開いたフォルダの `{ id, name, type, parent, count }`（`folders.list` と同じ形） |
| `state`  | `openScreen` の `state` で渡された値。開いているタブと一緒に保存され、アプリを開き直しても渡される                               |

## page の WASM と画面

画面・`inspect` の節の API には次のメソッドがある。`call` と `jobs` を使うには `plugin.json` の `page` が必要。

| メソッド                         | 内容                                                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `call(method, args?, opts?)`     | WASM の `call` を呼び出す。引数と戻り値の扱いは `format` の `call` と同じ。`opts.items` に素材やノートの ID を渡すと WASM の `targets` に渡る（読む権限は `jobs.start` の `items` と同じ）。引数のない関数で `opts` を渡すときは `args` に `undefined` を置く |
| `jobs.start(name, args?, place?, opts?)` | WASM の `job` を列の待ち行列に入れ、job の ID を返す。job で追加した素材とノートは `place`（フォルダの ID を持つ `{ folder? }`、省略時はライブラリの直下）に置く。`opts.lane` で列を、`opts.items` で WASM に渡す項目の ID を指定する（後述） |
| `jobs.stop(id)`                  | 待っている job は取り消し、動いている job は中止する                                                   |
| `jobs.list()`・`jobs.onChange(fn)` | このプラグインの job の一覧（古い順。終わったものは列ごとに新しい 20 件まで）と、状態が変わったときに呼ばれるリスナー |
| `models.state()`・`models.onChange(fn)` | `plugin.json` の `models` の状態（後述）と、状態が変わったときに呼ばれるリスナー。ダウンロード中は進み具合が変わるたびに呼ばれる |
| `models.download()`・`models.cancel()` | `models` のうちないものをダウンロードする・止める。`download` は終わると解決し、失敗したときと `cancel` で止めたときは reject する。止めたものは次は続きから読む |
| `openScreen(id, opts?)`          | このプラグインの画面を開く。`items` に項目の ID を、`state` に JSON の値を渡すと、画面の `api.entry()` の `items`・`state` で受け取れる。`{ newTab: true }` で新しいタブ、`{ peek: true }` で重ねて表示（Peek）で開く |
| `openFolder(id, opts?)`          | フォルダのページを開く。`id` は `folders.list` の `id`。`state` に JSON の値を渡すと、開いた拡張フォルダの詳細表示の `api.folder.state` で受け取れる。`{ newTab: true }` で新しいタブ、`{ peek: true }` で重ねて表示（Peek）で開く |
| `inspection(id)`                 | このプラグインの WASM の `inspect` が項目について返した `{ rows, data? }`。返していなければ `undefined` |
| `toast(message, opts?)`          | アプリ本体の通知を表示する。`opts` は `{ level?, action? }`。`level` は `info`（既定）・`success`・`warning`・`error` で、色とアイコンが変わる。`info`・`success` は 4 秒後に自動で閉じ、`warning`・`error` は閉じるボタンを押すまで表示される。`action`（`{ label, run }`）を渡すと通知にボタンが付き、押すと `run` を呼んで閉じる |
| `pickItems(opts?)`               | アプリ本体の素材選びのパレットを開き、選んだ素材の ID を選んだ順に配列で返す。閉じたときは空配列。`exts` で拡張子を絞り、`title` は入力欄に表示する（既定は「素材を検索」）。`multiple` が `true` なら複数を選べる（クリックと Enter で選択を切り替え、Ctrl Enter かパレットの下の「N 件を選択」で決める） |

job はプラグインの列ごとに 1 つずつ順に動き、列どうしは同時に動く。たとえば時間のかかる生成を既定の列で動かしながら、短い job を `jobs.start('prompt', args, place, { lane: 'llm' })` で別の列に入れると、生成を待たずに動く。

- 列の名前は英数字と `-`・`_` で 32 文字まで、先頭は英数字。`lane` を省略すると既定の列に入る
- 待っているか動いている job を持てる列は、既定の列を含めて 4 つまで。5 つ目の列に入れようとすると `jobs.start` は失敗する
- サイドバーには列ごとに 1 行表示され、中止ボタンはその列の動いている job を止める（待っている job は残る）。動いている job がなければ、待っている先頭の job を取り消す
- 列どうしはプラグインのデータと WASM が起動したコマンドを共有する（[wasm.md](wasm.md#job)）
- `opts.items` に素材やノートの ID を渡すと、WASM は `task::targets` でファイルとして受け取り、`host::read` で読める（`plugin.json` の `permissions` に素材は `read.asset`、ノートは `read.note` が要る）。存在しない ID があると `jobs.start` は失敗する

`jobs.list()` が返す job は次のプロパティを持つ。

| プロパティ | 内容                                                                     |
| ---------- | ------------------------------------------------------------------------ |
| `id`・`name` | job の ID と、`jobs.start` に渡した名前                                |
| `lane`     | `jobs.start` に渡した列の名前。既定の列の job にはない                   |
| `state`    | `waiting`・`running`・`done`・`failed`・`stopped` のいずれか             |
| `value`・`text` | WASM の `task::progress` で渡した進み具合（0〜1）と文               |
| `data`     | WASM の `task::progress` で渡した JSON を読んだ値。最後に渡したものを、動いているあいだだけ持つ |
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
| `target`                      | 詳細欄を開いている素材の `{ id, name, ext, url? }`                    |
| `rows`・`data`                | WASM の `inspect` が返した `rows` と `data`                           |
| `call`・`jobs`・`models`・`openScreen`・`openFolder`・`inspection`・`toast`・`pickItems` | [page の WASM と画面](#page-の-wasm-と画面)              |

## ライブラリの操作

名前と引数は CLI の JSON-RPC と同じで、`api.items.list({ tags: ['資料'] })` のように呼ぶ。書き換えた結果は、操作が終わったあとに画面の API の `libraryItems()` と `onItemsChange` に反映される。

- フォルダは ID で指す（引数の `folder`）。返す項目の `folder` は入っているいちばん内側のフォルダの `{ id, name, path }` で、ライブラリの直下なら `null`
- ID は `folders.list` で調べる。名前を変えても変わらない
- フォルダの種類（`type`）は、印のないフォルダが `null`、拡張フォルダが `<プラグイン ID>/<名前>`

| 操作                                                                  | 内容                                                                                 |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `library.info()`                                                      | 開いているライブラリの `{ root, name, assets, notes, folders, tags }`（場所・名前・素材とノートとフォルダとタグの数） |
| `items.list(p?)`・`items.get({ id })`                                 | 項目の一覧と取得。一覧は更新順で `{ total, items }` を返す（下記）                    |
| `items.import({ paths, url?, move?, folder?, tags? })`                | ファイルかフォルダを取り込み、`{ items, folders, skipped, failed }` を返す。フォルダは中身ごとフォルダになり、`.meta` にフォルダの素材の種類があるフォルダは 1 件の素材になる。`move` を省略すると設定の取り込み方に従う |
| `items.importUrl({ url, name?, referer?, cookie?, folder?, tags? })`  | URL のファイルをダウンロードして取り込む。`cookie` はダウンロード元と同じホストにだけ送る |
| `items.addLink({ url, name?, folder?, tags? })`                       | ページの URL をショートカットとして追加する。`name` を省略するとページのタイトル    |
| `items.importData({ name, data, url?, folder?, tags? })`              | Base64 のデータを取り込む。`name` は拡張子つきのファイル名                           |
| `items.create({ type, name, folder?, tags? })`                        | 自分の種類（`plugin.json` の `folder` の `handles` のうち `assets` にないもの）のフォルダの素材を空で作る。名前が重なったら番号を付ける。スクリプトからだけ使える |
| `items.files`・`items.readFile`・`items.readText`・`items.writeFile`・`items.removeFile` | フォルダの素材の中のファイル（サブフォルダの中を含む）の一覧（`{ path, size, mtime }`）・読み取り（Base64・文字列）・書き込み（`data` か `text`。一時ファイルに書いてから置き換え、途中のフォルダは作る）・削除。パスは `/` 区切り。自分の種類の素材にだけ使える。スクリプトからだけ使える |
| `items.replace({ id, data })`                                         | 素材のファイル内容を Base64 の `data` に置き換える。フォルダの素材には使えない      |
| `items.update({ id, addTags?, removeTags?, addAliases?, removeAliases?, memo?, url? })` | タグと別名の追加・削除、メモと URL の変更。`memo`・`url` は空文字列で消す |
| `items.setTags({ id, tags })`・`items.rename({ id, name })`・`items.move({ id, folder? })` | タグの置き換え・名前の変更・フォルダの移動（`folder` を省略するとライブラリの直下） |
| `items.delete({ id })`                                                | ごみ箱に移動                                                                         |
| `notes.read({ id })`                                                  | ノートの本文（Markdown）の読み取り                                                   |
| `notes.create({ name, body?, url?, folder?, tags? })`                 | ノートの作成。同じ名前のノートがあれば名前の末尾に番号を付ける                      |
| `notes.write({ id, body })`・`notes.append({ id, text })`             | 本文の書き換えと末尾への追記                                                         |
| `tags.list()`・`tags.rename({ from, to })`                            | タグと件数の一覧と、名前の変更。`rename` はサブタグと項目に付いたタグも変え、変えた項目の数を `{ items }` で返す |
| `folders.list(p?)`                                                    | すべてのフォルダの `{ id, name, type, parent, count }`（`parent` は親のフォルダの ID で、直下なら `null`。`count` は直下の項目数）。`type` を指定するとその種類だけ |
| `folders.create({ name, folder?, type? })`                            | `folder` の中にフォルダを作り、`folders.list` と同じ形で返す。名前が重なったら番号を付ける。`type` を省略すると印のないフォルダ。`type` に書けるのは拡張フォルダの種類（`plugin.json` の `folder` の `assets`）だけで、フォルダの素材は `items.create` で作る |
| `folders.rename({ id, name })`・`folders.delete({ id })`              | 名前の変更と削除。拡張フォルダは中身をひとつ上のフォルダに移してから、`.meta` と一緒にごみ箱に移す。印のないフォルダは削除できない |
| `search.content({ query, limit? })`                                   | AI 検索。AI 機能と AI 検索が有効なときだけ使える。項目に一致の度合い（`score`）と、当たった区間の始まりの秒（`at`）を足して返す。`limit` の既定は 20 |
| `search.embed({ text })`                                              | 文の埋め込みベクトル。AI 機能が有効なときだけ使える                                  |
| `export.clipboard({ text })`                                          | クリップボードへのコピー                                                             |
| `export.file({ name, data })`                                         | 保存先をユーザーに選ばせて Base64 の `data` を書き出し、書き出した先のパスを返す。選ばれなければ `null` |
| `app.show(p?)`・`app.quit()`                                          | ウィンドウの表示（`id` を指定するとその項目を開く）とアプリの終了                    |

- `items.removeFile` はごみ箱に移さずに消す。消したファイルは戻せない
- `items.list` の引数は `{ query?, tags?, folder?, deep?, type?, exts?, limit?, offset? }`。`query` は名前・別名・メモ・ノートの本文で探す語で、空白で区切るとすべてを含む項目になる。`tags` はサブタグも含み、複数指定するとすべてが付いている項目。`folder` は直下の項目だけで、`deep: true` で中のフォルダの項目も含める。`folder` が空文字列ならフォルダなし。`type` は `note` か `asset`。`limit` の既定は 50

操作が返す項目（`OpItem`）は次のプロパティを持つ。

| プロパティ | 内容                                                                     |
| ---------- | ------------------------------------------------------------------------ |
| `id`・`name` | ID と名前                                                              |
| `ext`      | 拡張子（小文字）。フォルダの素材は種類（`<プラグイン ID>/<名前>`）       |
| `type`     | `note` か `asset`                                                        |
| `folder`   | 入っているいちばん内側のフォルダの `{ id, name, path }`。直下なら `null` |
| `tags`・`aliases`・`memo`・`url` | タグ・別名・メモ・URL（ないときは `null`）           |
| `file`     | ファイルのパス。フォルダの素材はフォルダのパス                           |
| `mtime`    | 更新日時（ミリ秒）                                                       |
| `width`・`height` | 画像などの大きさ。分かるものだけ                                  |

## スタイルと UI 要素

- 下の表のアプリ本体の CSS 変数を利用できる。`@patchouli/ui` の部品もこの変数で描かれる。SDK の `Token` 型も同じ一覧で、表にない変数は予告なく変わる。独自スタイルは CSS Modules で書く（[独自のスタイル](#独自のスタイル)）
- `mount`・`embed`・`screens`・`code`・`inspect` の描画領域内では、標準の `button`・`input`・`select`・`textarea` にアプリ本体と統一されたスタイルが適用される（プラグイン側の CSS で上書き可能）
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
