import { createContext, useContext } from 'solid-js'
import { isFolderItem } from '../model/folder'
import { BUILTIN_FORMATS } from './builtin'
import type { FormatInfo } from './types'

const Formats = createContext<() => ReadonlyMap<string, FormatInfo>>(() => BUILTIN_FORMATS)

/** 渡さなければコア機能のものだけ。プラグインを読み直すと変わるので、関数で渡す。 */
export const FormatsProvider = Formats

export const useFormats = () => useContext(Formats)

/** フォルダの素材と拡張フォルダの種類（assets）。並びはプラグインのスクリプトの kinds に書いた順。 */
export const folderKinds = (formats: ReadonlyMap<string, FormatInfo>) =>
  [...formats.values()].filter((f) => isFolderItem(f.ext))
