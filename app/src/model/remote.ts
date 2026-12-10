import type { RemotePermission } from '../backend/types'

/** 並びと文言は src-tauri/core/src/ops/list.rs の REMOTE_PERMISSIONS・permission_label と合わせる。 */
export const REMOTE_PERMISSIONS: { id: RemotePermission; label: string }[] = [
  { id: 'read.metadata', label: '名前・タグなどの情報を読み取り' },
  { id: 'read.note', label: 'ノートの本文を読み取り' },
  { id: 'search.similar', label: 'AI で内容の近い項目を検索' },
  { id: 'create.note', label: 'ノートを作成' },
  { id: 'write.note', label: 'ノートの本文を書き換え' },
  { id: 'write.metadata', label: '名前・タグ・フォルダを変更' },
  { id: 'create.asset', label: '素材を追加' },
  { id: 'delete.item', label: '項目・フォルダを削除' },
  { id: 'app.window', label: 'ウィンドウを表示・アプリを終了' },
]
