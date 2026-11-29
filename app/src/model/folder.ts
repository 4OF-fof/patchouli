/** 拡張フォルダ。ライブラリの直下にあり、中はその種類のプラグインが読み書きする。 */
export interface Folder {
  id: string
  name: string
  /** 種類。「<プラグイン ID>/<名前>」 */
  type: string
  cover: FolderCover
  mtime: number
  touched: string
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
