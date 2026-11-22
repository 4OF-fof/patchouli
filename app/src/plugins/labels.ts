import type { ConflictType, On, Permission, PluginSource } from './types'

export const PERMISSION: Record<Permission, string> = {
  'read.metadata': '名前やタグなどを読み取り',
  'read.note': 'ノートの本文を読み取り',
  'read.asset': '素材のファイルを読み取り',
  'search.similar': 'ライブラリ全体から AI で検索',
  'create.note': 'ノートを作成',
  'write.note': 'ノートの本文を書き換え',
  'write.metadata': '名前とタグを変更',
  'create.asset': '素材を登録',
  'write.asset': '素材のファイルを置き換え',
  'export.clipboard': 'クリップボードにコピー',
  'export.file': 'ファイルを書き出し',
}

export const SCRIPT_ACCESS = {
  label: 'スクリプト',
  text: 'アプリの画面上で直接動作するスクリプトを含むため、次の操作が可能です。',
  can: ['ライブラリ全体の読み取り・編集・削除', 'アプリの操作', '外部との通信'],
}

export const ON: Record<On, string> = {
  menu: '右クリックメニュー',
  added: '取り込んだとき',
  changed: '内容を変更したとき',
  edited: '名前・タグ・所属を変更したとき',
}

export const CONFLICT_TYPE: Record<ConflictType, string> = {
  format: 'ファイル形式',
  link: 'URL',
  note: 'コードブロック',
}

export const handleLabel = (type: ConflictType, value: string) => (type === 'format' ? `.${value}` : value)

/** src-tauri/core/src/plugin/mod.rs の Type::subject と合わせる。 */
export const clashTarget = (type: ConflictType, value: string) =>
  type === 'note' ? `コードブロックの「${value}」` : `「${handleLabel(type, value)}」`

export const sourceLabel = (s: PluginSource) => ('github' in s ? `github.com/${s.github}` : s.local)
