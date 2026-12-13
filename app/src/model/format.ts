/* 素材の形式と見せ方。デスクトップではコアが決めて渡す。BUILTIN_FORMATS は見本と Storybook で使う。 */
import { createContext, useContext } from 'solid-js'
import type { IconRef } from '@patchouli/ui'
import archive from '../../plugins/archive/plugin.json'
import audio from '../../plugins/audio/plugin.json'
import image from '../../plugins/image/plugin.json'
import video from '../../plugins/video/plugin.json'
import { isFolderItem } from './folder'

/** サムネイルの表示方法。 */
export type Fit = 'center' | 'top' | 'contain'

/** 本体がそのまま出す種類。 */
export type Media = 'image' | 'video' | 'audio'

export interface FormatInfo {
  ext: string
  /** 形式の名前。 */
  name: string
  thumbnail: boolean
  /** 詳細に出す画像をコアが作る。 */
  decoded?: boolean
  /** アーカイブとして中のファイルを一覧できる。 */
  archive?: boolean
  /** 本体が読むショートカット。 */
  link?: boolean
  /** フォルダの素材の種類のアイコン。 */
  icon?: IconRef
}

export type ItemView =
  | { kind: 'image'; url?: string }
  | { kind: 'video' }
  | { kind: 'audio' }
  /** ファイルが指す URL。ページをそのまま出す。 */
  | { kind: 'link'; url: string }
  /** アーカイブの中のノート。読み取り専用で表示する。 */
  | { kind: 'note'; text: string }

/** ファイルの詳細。 */
export interface ItemDetails {
  size: number
  rows: { label: string; value: string }[]
  /** 素材が指す URL。あれば、サイズの代わりに押して開ける URL の行を出す。 */
  url?: string
}

/** 本体が読むショートカット。src-tauri/core/src/library/shortcut.rs と合わせる。 */
const SHORTCUT: FormatInfo = { ext: 'url', name: 'ショートカット', thumbnail: true, link: true }

const formatsOf = (m: { name: string; types: { item: { files: string[] } } }, f: Partial<FormatInfo>) =>
  m.types.item.files.map((ext): [string, FormatInfo] => [ext, { ext, name: m.name, thumbnail: true, ...f }])

export const BUILTIN_FORMATS: ReadonlyMap<string, FormatInfo> = new Map([
  [SHORTCUT.ext, SHORTCUT],
  ...formatsOf(image, {}),
  ...formatsOf(video, {}),
  ...formatsOf(audio, {}),
  ...formatsOf(archive, { thumbnail: false, archive: true }),
])

const Formats = createContext<() => ReadonlyMap<string, FormatInfo>>(() => BUILTIN_FORMATS)

/** 渡さなければ BUILTIN_FORMATS。ライブラリを開き直すと変わるので、関数で渡す。 */
export const FormatsProvider = Formats

export const useFormats = () => useContext(Formats)

/** フォルダの素材の種類。 */
export const folderKinds = (formats: ReadonlyMap<string, FormatInfo>) =>
  [...formats.values()].filter((f) => isFolderItem(f.ext))
