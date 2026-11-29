import type { ConflictType, On, Permission, PluginSource } from './types'

export const PERMISSION: Record<Permission, string> = {
  'read.metadata': '情報の読み取り',
  'read.note': 'ノートの読み取り',
  'read.asset': 'ファイルの読み取り',
  'search.similar': '類似検索',
  'create.note': 'ノートの作成',
  'write.note': 'ノートの編集',
  'write.metadata': '名前とタグの変更',
  'create.asset': '素材の追加',
  'write.asset': 'ファイルの置き換え',
  'export.clipboard': 'クリップボードへのコピー',
  'export.file': 'ファイルの書き出し',
  folder: '拡張フォルダの読み書き',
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
