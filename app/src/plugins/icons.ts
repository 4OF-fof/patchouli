/*
 * プラグインが書いたアイコン名を、描けるアイコンにする。plugin.json の icons にある名前ならそのプラグインのアイコン、
 * なければ本体のアイコン。どちらにもない名前は plugin のアイコンにし、プラグインのログに出す。
 */
import { ICON_NAMES, type IconRef } from '@patchouli/ui'

/** プラグインが用意したアイコン。icons は名前 → data URL。src-tauri/core/src/plugin/mod.rs の IconSet と合わせる。 */
export interface IconSet {
  plugin: string
  icons: Record<string, string>
}

let sets = new Map<string, Record<string, string>>()
const reported = new Set<string>()
let report: (plugin: string, text: string) => void = () => {}

/** ライブラリを開いたときとプラグインを読み直したときに入れ替える。 */
export function setPluginIcons(list: IconSet[]) {
  sets = new Map(list.map((s) => [s.plugin, s.icons]))
  reported.clear()
}

/** 見つからない名前を知らせる先。 */
export function onMissingIcon(fn: (plugin: string, text: string) => void) {
  report = fn
}

export function pluginIcon(plugin: string, name: string | undefined): IconRef {
  if (!name) return 'plugin'
  const src = sets.get(plugin)?.[name]
  if (src) return { src }
  const own = ICON_NAMES.find((n) => n === name)
  if (own) return own
  const key = `${plugin}\n${name}`
  if (!reported.has(key)) {
    reported.add(key)
    report(plugin, `アイコン「${name}」が見つかりません`)
  }
  return 'plugin'
}
