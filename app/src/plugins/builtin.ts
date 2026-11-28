/*
 * コア機能の plugin.json と、そこから決めた形式・ノートに足すもの・一覧。デスクトップでは Rust 側が同じ決まりで決めて渡すので、
 * ここで決めたものは見本と Storybook で使う。
 */
import archive from '../../plugins/archive/plugin.json'
import audio from '../../plugins/audio/plugin.json'
import image from '../../plugins/image/plugin.json'
import mermaid from '../../plugins/mermaid/plugin.json'
import rules from '../../plugins/sdk/rules.json'
import video from '../../plugins/video/plugin.json'
import youtube from '../../plugins/youtube/plugin.json'
import type {
  CapPart,
  CodeInfo,
  Conflict,
  ConflictType,
  Deps,
  FormatInfo,
  Manifest,
  NotesInfo,
  Permission,
  PluginReport,
  PluginStatus,
  Type,
} from './types'

export const BUILTIN_MANIFESTS: Manifest[] = [image, video, audio, archive, youtube, mermaid]

/** コア機能の WASM が受け持つもの。デスクトップでは Rust 側が WASM の書き出しから決める。 */
const WASM_PARTS: Record<string, CapPart[]> = {
  'patchouli.image': ['thumbnail', 'details', 'excerpt'],
  'patchouli.video': ['thumbnail', 'details', 'excerpt'],
  'patchouli.audio': ['thumbnail', 'details', 'excerpt', 'waveform'],
  'patchouli.archive': ['archive'],
  'patchouli.youtube': ['link-thumbnail', 'link-details'],
}

/** コア機能のスクリプト。src-tauri/core/build.rs の UI_PLUGINS と合わせる。 */
const SCRIPTS = new Set(['patchouli.youtube', 'patchouli.mermaid'])

const SCRIPT = 'script.js'

const TYPES: readonly Type[] = ['format', 'link', 'note', 'page', 'action', 'inspect']
const EXCLUSIVE: readonly ConflictType[] = ['format', 'link', 'note']

/** 本体が読むショートカット。src-tauri/core/src/library/shortcut.rs と合わせる。 */
const SHORTCUT: FormatInfo = { ext: 'url', name: 'ショートカット', thumbnail: true, link: true }

const RESERVED: Partial<Record<Type, string[]>> = rules.reserved

const handlesOf = (m: Manifest, t: Type) => {
  const h = m.types[t]?.handles
  return Array.isArray(h) ? [...new Set(h.map((v) => v.toLowerCase()))] : []
}

/** handles の値ごとに使うプラグイン。src-tauri/core/src/plugin/mod.rs と同じく、競合したら後のものを使う。 */
function resolve(manifests: Manifest[]) {
  const owners = new Map<ConflictType, Map<string, Manifest>>()
  const conflicts: Conflict[] = []
  for (const t of EXCLUSIVE) {
    const by = new Map<string, Manifest[]>()
    for (const m of manifests.toReversed())
      for (const v of handlesOf(m, t)) if (!RESERVED[t]?.includes(v)) by.set(v, [...(by.get(v) ?? []), m])
    const own = new Map<string, Manifest>()
    for (const [value, [first, ...rest]] of [...by].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
      if (!first) continue
      own.set(value, first)
      if (rest.length)
        conflicts.push({ type: t, value, plugins: [first, ...rest].map((m) => m.id), chosen: first.id, picked: false })
    }
    owners.set(t, own)
  }
  return { owners, conflicts }
}

const resolved = resolve(BUILTIN_MANIFESTS)

const owned = (t: ConflictType, m: Manifest) =>
  [...(resolved.owners.get(t) ?? [])].flatMap(([v, o]) => (o === m ? [v] : [])).toSorted()

function formatsOf(): Map<string, FormatInfo> {
  const formats = new Map<string, FormatInfo>([[SHORTCUT.ext, SHORTCUT]])
  for (const [ext, m] of resolved.owners.get('format') ?? []) {
    const parts = WASM_PARTS[m.id] ?? []
    formats.set(ext, {
      ext,
      plugin: m.id,
      name: m.name,
      thumbnail: parts.includes('thumbnail'),
      ...(SCRIPTS.has(m.id) && { module: SCRIPT }),
      ...(parts.includes('archive') && { archive: true }),
    })
  }
  return formats
}

const depsOf = (m: Manifest): Deps => {
  const commands: NonNullable<Deps['commands']> = {}
  const plugins: NonNullable<Deps['plugins']> = {}
  for (const c of Object.values(m.types)) {
    for (const [name, d] of Object.entries(c?.dependencies?.commands ?? {}))
      commands[name] = { ...(commands[name] ?? d), optional: (commands[name]?.optional ?? true) && !!d.optional }
    for (const [id, d] of Object.entries(c?.dependencies?.plugins ?? {}))
      plugins[id] = { ...(plugins[id] ?? d), optional: (plugins[id]?.optional ?? true) && !!d.optional }
  }
  return { commands, plugins }
}

/** src-tauri/core/src/plugin/mod.rs の Manifest::fetch と合わせる。 */
const fetchOf = (m: Manifest) => [
  ...new Set(
    Object.values(m.types).flatMap((c) =>
      (c?.fetch ?? []).map((f) =>
        typeof f === 'string' ? f : `設定：${m.settings?.find((s) => s.key === f.setting)?.label ?? f.setting}`,
      ),
    ),
  ),
]

const permissionsOf = (m: Manifest): Permission[] => [
  ...new Set([
    ...(m.types.format ? (['read.asset'] as const) : []),
    ...Object.values(m.types).flatMap((c) => c?.permissions ?? []),
  ]),
]

export const statusOf = (m: Manifest, builtin: boolean): PluginStatus => ({
  id: m.id,
  name: m.name,
  version: m.version,
  description: m.description ?? '',
  ...(m.icon && { icon: m.icon }),
  builtin,
  dev: false,
  enabled: true,
  state: 'active',
  types: TYPES.filter((t) => m.types[t]),
  dependencies: depsOf(m),
  via: [],
  caps: (WASM_PARTS[m.id] ?? []).map((part) => ({ part, by: 'wasm' })),
  formats: owned('format', m),
  links: owned('link', m),
  inspects: handlesOf(m, 'inspect'),
  code: owned('note', m),
  ...(m.types.action && { actions: m.types.action.handles ?? [] }),
  on: m.types.action?.on ?? [],
  permissions: permissionsOf(m),
  script: SCRIPTS.has(m.id),
  fetch: fetchOf(m),
  settings: [],
  problems: [],
})

export const BUILTIN_FORMATS: ReadonlyMap<string, FormatInfo> = formatsOf()

/** ノートに足すもの。コア機能はスクリプトが描く。 */
export const BUILTIN_NOTES: NotesInfo = {
  code: [...(resolved.owners.get('note') ?? [])]
    .flatMap(([lang, m]): CodeInfo[] =>
      SCRIPTS.has(m.id) ? [{ lang, plugin: m.id, by: 'script', module: SCRIPT }] : [],
    )
    .toSorted((a, b) => (a.lang < b.lang ? -1 : 1)),
  slash: [],
}

export const builtinReport = (): PluginReport => ({
  plugins: BUILTIN_MANIFESTS.map((m) => statusOf(m, true)),
  conflicts: resolved.conflicts,
})
