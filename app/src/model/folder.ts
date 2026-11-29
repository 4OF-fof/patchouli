import type { PluginStatus, ScreenInfo } from '../plugins/types'

/** 拡張フォルダ。ライブラリの直下にあり、中はその種類のプラグインが読み書きする。 */
export interface Folder {
  id: string
  name: string
  /** 種類。「<プラグイン ID>/<名前>」 */
  type: string
  cover: FolderCover
  mtime: number
  touched: string
  /** 中のファイルを素材として扱う。中は同じ ID のプロジェクトとして読む */
  assets: boolean
}

/** プラグインが決めるカードの表紙。image は中の画像のパス */
export interface FolderCover {
  image?: string
  text?: string
}

/** 種類を、プラグイン ID と種類の名前に分ける */
export function splitType(type: string): { plugin: string; kind: string } {
  const at = type.indexOf('/')
  return at < 0 ? { plugin: '', kind: type } : { plugin: type.slice(0, at), kind: type.slice(at + 1) }
}

/** 種類を受け持つ画面。プラグインがないか有効でなければ undefined */
export function folderScreen(screens: ScreenInfo[], type: string) {
  const { plugin, kind } = splitType(type)
  return screens.find((s) => s.plugin === plugin && s.folder === kind)
}

/** 画面がないときに出す文。plugin はその種類のプラグインの状態 */
export function missingText(type: string, plugin: Pick<PluginStatus, 'name' | 'state'> | undefined) {
  if (!plugin) return `「${splitType(type).plugin}」のプラグインがありません`
  return plugin.state === 'disabled' ? `「${plugin.name}」が無効です` : `「${plugin.name}」を読み込めません`
}
