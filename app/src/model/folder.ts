import type { IconRef } from '@patchouli/ui'
import type { PluginStatus, ScreenInfo } from '../plugins/types'
/** ライブラリのフォルダ。印のないフォルダと拡張フォルダをまとめて扱う。 */
export interface Folder {
  id: string
  name: string
  /** 印のないフォルダは null、拡張フォルダは「<プラグイン ID>/<名前>」 */
  type: string | null
  /** 親のフォルダの ID。ライブラリの直下なら null */
  parent: string | null
  mtime: number
  touched: string
  hue: number
}

/** 拡張フォルダの種類。印のないフォルダは undefined。フォルダの素材の種類は項目の ext に入る */
export const extensionOf = (f: Pick<Folder, 'type'>) => f.type ?? undefined

/** 項目の ext が、フォルダの素材の種類（<プラグイン ID>/<名前>）か */
export const isFolderItem = (ext: string) => ext.includes('/')

/** フォルダのアイコン。拡張フォルダは種類の画面のアイコン */
export function folderIcon(f: Pick<Folder, 'type'>, screens: ScreenInfo[]): IconRef {
  if (f.type === null) return 'folder'
  return folderScreen(screens, f.type)?.icon ?? 'folder'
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
