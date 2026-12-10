/*
 * プラグインが書いたアイコン名を、描けるアイコンにする。plugin.json の icons にある名前ならそのプラグインのアイコン、
 * なければ本体のアイコン。項目のアイコンを省いたときや、どちらにもない名前のときはプラグイン自体のアイコン（plugin.json の icon）、
 * それもなければ plugin のアイコンにする。見つからない名前はプラグインのログに出す。
 */
import { ICON_NAMES, type IconRef } from '@patchouli/ui'

/** プラグインのアイコン。icons は名前 → data URL。src-tauri/core/src/plugin/mod.rs の IconSet と合わせる。 */
export interface IconSet {
  plugin: string
  icon?: string
  icons: Record<string, string>
}

let sets = new Map<string, IconSet>()
const reported = new Set<string>()
let report: (plugin: string, text: string) => void = () => {}

/** ライブラリを開いたときとプラグインを読み直したときに入れ替える。 */
export function setPluginIcons(list: IconSet[]) {
  sets = new Map(list.map((s) => [s.plugin, s]))
  reported.clear()
}

/** 見つからない名前を知らせる先。 */
export function onMissingIcon(fn: (plugin: string, text: string) => void) {
  report = fn
}

/** icons か本体のアイコンから name を探す。 */
export function iconIn(icons: Record<string, string> | undefined, name: string | undefined): IconRef | undefined {
  if (!name) return undefined
  const src = icons?.[name]
  return src ? { src } : ICON_NAMES.find((n) => n === name)
}

const found = (plugin: string, name: string | undefined) => {
  const icon = iconIn(sets.get(plugin)?.icons, name)
  const key = `${plugin}\n${name}`
  if (!icon && name && !reported.has(key)) {
    reported.add(key)
    report(plugin, `アイコン「${name}」が見つかりません`)
  }
  return icon
}

/** プラグイン自体のアイコン。 */
export const ownIcon = (plugin: string): IconRef => found(plugin, sets.get(plugin)?.icon) ?? 'plugin'

/** プラグインが画面・/ メニュー・右クリックメニューの項目に書いたアイコン。 */
export const pluginIcon = (plugin: string, name: string | undefined): IconRef => found(plugin, name) ?? ownIcon(plugin)
