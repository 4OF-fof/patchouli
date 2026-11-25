import { PERMISSION, SCRIPT_ACCESS } from '../../plugins/labels'
import type { CapPart, CommandStatus, Deps, Permission, PluginStatus, Prepared } from '../../plugins/types'

export const PART: Record<CapPart, string> = {
  thumbnail: 'サムネイル',
  view: '詳細表示',
  hover: 'ホバー表示',
  details: 'ファイルの詳細',
  embed: '埋め込み表示',
  menu: '右クリックメニュー',
  excerpt: '内容の読み取り',
  waveform: '音声の波形',
  archive: 'アーカイブの内容表示',
  'link-thumbnail': 'URL のサムネイル',
  'link-details': 'URL の詳細',
  'link-excerpt': 'URL の内容の読み取り',
  inspect: 'ファイルの解析',
  'page-call': '画面からの処理',
  job: 'バックグラウンド処理',
}

export const STATE_LABEL: Partial<Record<PluginStatus['state'], string>> = {
  missing: '未導入',
  broken: '読み込み不可',
  blocked: '使用不可',
  disabled: '無効',
}

export const TOOLS = '外部ツール'

const added = (p: PluginStatus) => !p.dev && !p.builtin

export type Group = 'all' | 'core' | 'format' | 'link' | 'other' | 'dev' | 'tools'

export const GROUPS: { key: Exclude<Group, 'tools'>; label: string; has: (p: PluginStatus) => boolean }[] = [
  { key: 'all', label: 'すべて', has: (p) => !p.builtin },
  { key: 'core', label: 'コア機能', has: (p) => p.builtin },
  { key: 'format', label: 'ファイル形式', has: (p) => added(p) && p.formats.length > 0 },
  { key: 'link', label: 'URL', has: (p) => added(p) && p.formats.length === 0 && p.links.length > 0 },
  { key: 'other', label: 'その他', has: (p) => added(p) && p.formats.length === 0 && p.links.length === 0 },
  { key: 'dev', label: '開発版', has: (p) => p.dev },
]

/** 入れ直すまで使えないもの */
export const absent = (p: PluginStatus) => p.state === 'missing' || p.state === 'broken'

export const fromGithub = (p: PluginStatus) => !!p.source && 'github' in p.source

/** 確かめてもらわずに入れてよいか */
export const quiet = (r: Prepared) =>
  !r.first && !r.added.full && !r.added.permissions.length && !r.added.commands.length && !r.added.fetch.length

export const targets = (t: NonNullable<PluginStatus['actions']>) =>
  t === 'all' ? ['すべての項目'] : t === 'files' ? ['ノート以外のファイル'] : t.map((x) => `.${x}`)

const describe = (d: object) => ('description' in d && typeof d.description === 'string' ? d.description : undefined)

export interface Need {
  name: string
  need: '必須' | '任意'
  min?: string
  from?: string
  description?: string
}

export const needs = (p: PluginStatus, k: keyof Deps): Need[] => [
  ...Object.entries(p.dependencies[k] ?? {}).map(([name, d]) => ({
    name,
    need: d.optional ? ('任意' as const) : ('必須' as const),
    min: d.min,
    description: describe(d),
  })),
  ...(k === 'commands'
    ? p.via.map((v) => ({ name: v.name, need: v.required ? ('必須' as const) : ('任意' as const), from: v.plugin }))
    : []),
]

export const needLabel = (d: Need) =>
  [d.need, d.min && `${d.min} 以上`, d.from && `${d.from} から使用`].filter(Boolean).join('・')

export const fullAccess = (p: PluginStatus) => p.script || p.caps.some((c) => c.by === 'script')

export interface Badge {
  label: string
  /** 本体と同じ権限で動くもの */
  strong?: boolean
}

/** 権限の札。読み書きの権限・通信・スクリプト・外部ツールの実行の順に並べる */
export const badges = (p: PluginStatus): Badge[] => {
  const own = new Set<string>(p.permissions)
  if (p.formats.length) own.add('read.asset')
  const perms = Object.keys(PERMISSION).filter((x): x is Permission => own.has(x))
  return [
    ...perms.map((x) => ({ label: PERMISSION[x] })),
    ...p.fetch.map((h) => ({ label: `通信（${h}）` })),
    ...(fullAccess(p) ? [{ label: SCRIPT_ACCESS.label, strong: true }] : []),
    ...(needs(p, 'commands').length ? [{ label: '外部ツールの実行', strong: true }] : []),
  ]
}

/** 見つからない必須の外部ツール */
export const missingTools = (p: PluginStatus, commands: CommandStatus[] | undefined) =>
  commands
    ? [...new Set(needs(p, 'commands').flatMap((n) => (n.need === '必須' ? [n.name] : [])))].filter(
        (name) => !commands.find((c) => c.name === name)?.path,
      )
    : []

/** カードと一覧の印の色。コア機能はアクセント、ほかは id から選ぶ */
export const markColor = (p: PluginStatus) => {
  if (p.builtin) return 'var(--accent)'
  if (p.dev) return 'var(--faint)'
  let h = 0
  for (const ch of p.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return `var(--base0${'89abcdef'[h % 8]})`
}

const graphemes = new Intl.Segmenter('ja', { granularity: 'grapheme' })

export const markOf = (name: string) => {
  const [first] = graphemes.segment(name.replace(/^[.\s]+/, ''))
  return first ? first.segment.toUpperCase() : '?'
}
