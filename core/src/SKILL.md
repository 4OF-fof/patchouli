---
name: patchouli
description: 素材とノートを管理するアプリ Patchouli のライブラリを CLI で検索・取り込み・編集する。ユーザーが Patchouli の素材・ノート・タグ・フォルダを検索・追加・編集したいときに使う。
---

# Patchouli CLI

`{{command}}` で Patchouli のライブラリを操作する。コアが動いていなければ起動してから操作する。

- 初回接続時と、まだ許可していないライブラリを指定したときは、コアの窓に接続の許可の確認が出るため、ユーザーが許可するまで待機する。
- 操作対象のライブラリは毎回 `--library <ID か名前>` で指定する。指定できるライブラリは `{{command}} libraries` で確認する。どのライブラリか決められない場合はユーザーに確認する。
- 指定したライブラリを操作できない場合（許可されない・秘匿ライブラリのパスワードを入力されないなど）はユーザーに伝え、指示なしに別のライブラリを指定して操作を続けない。
- 標準の出力形式は人間向けのテキスト表示。プログラムから結果を読み取る場合は `--json` を付けて JSON で取得する。
- 素材とノートは ID で指定する。ID は `list` や `show` で確認できる。
- フォルダも ID で指定する。ID は `folders` で確認できる。
- `--body -` のようにテキストを受け取るオプションに `-` を指定すると標準入力から読み取る。長文を渡す際に使用する。
- 削除した素材・ノート・フォルダはライブラリの削除済みに移動し、`trash` で確認して `restore` で復元できる。ユーザーから指示されていない削除は行わない。

## 使用例

```sh
{{command}} libraries
{{command}} list 夕焼け --tag 風景 --library 素材 --json
{{command}} note create 打ち合わせメモ --folder <フォルダの ID> --body - --library 素材
{{command}} import ./photos --folder <フォルダの ID> --tag 参考 --library 素材
{{command}} update <ID> --add-tag 採用 --remove-tag 候補 --library 素材
```

## コマンド一覧

```text
{{reference}}
```
