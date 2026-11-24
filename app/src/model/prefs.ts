import { createSignal } from 'solid-js'
import { toHex } from './color'
import { applyScheme, colorOf, schemes } from './colorScheme'

export type Sort = 'moved' | 'name' | 'kind'
/** カードの段の高さ（px）。帯のスライダーでこの段階から選ぶ */
export const CARD_SIZES: readonly number[] = [80, 110, 140, 180, 240]
const CARD_DEFAULT = 140
/** プラグインが足す画面。プラグインの id と画面の id を / でつなぐ。 */
export type ScreenStart = `screen:${string}`
/** 起動したときや新しいタブで開く page。各 page が書き出した形で持つ */
export type StartPage = Record<string, unknown> & { s: string }

/** この端末の画面まわりの設定。 */
export interface Prefs {
  /** 起動したときに開く page。last なら前に開いていたタブを戻す */
  start: 'last' | StartPage
  /** start が last のときに、新しいタブで開く page */
  newTab: StartPage
  /** 前後の項目への移動で、端まで来たら反対の端に回るか */
  wrap: boolean
  /** ノートのリンクを押したときの開き方 */
  openLink: 'peek' | 'here' | 'tab'
  theme: 'system' | 'light' | 'dark'
  /** 使う配色の id。standard なら標準。 */
  scheme: string
  /** サイドバーを重ねずに左のペインとして出すか */
  sidebarPinned: boolean
  /** page の種類ごとのカードの段の高さ（px） */
  cardSizes: Partial<Record<string, number>>
  sort: Sort
  /** 動画や音声のサムネイルにマウスを乗せたときに再生するか */
  hoverPreview: boolean
  /** サムネイルで再生するときに音を出すか */
  hoverSound: boolean
  noteFont: 'S' | 'M' | 'L'
  noteWidth: 'narrow' | 'normal' | 'wide'
  /** ノートで、右に情報の列を出すか */
  noteInfo: boolean
  /** 素材の詳細で、右に情報の列を出すか */
  assetInfo: boolean
}

export const DEFAULT_PREFS: Prefs = {
  start: { s: 'all' },
  newTab: { s: 'all' },
  wrap: false,
  openLink: 'peek',
  theme: 'dark',
  scheme: 'standard',
  sidebarPinned: false,
  cardSizes: {},
  sort: 'moved',
  hoverPreview: true,
  hoverSound: false,
  noteFont: 'M',
  noteWidth: 'normal',
  noteInfo: false,
  assetInfo: false,
}

const KEY = 'patchouli.prefs'

type Picked = Exclude<keyof Prefs, 'cardSizes' | 'start' | 'newTab'>

const CHOICES: { [K in Picked]: readonly Prefs[K][] } = {
  wrap: [true, false],
  openLink: ['peek', 'here', 'tab'],
  theme: ['system', 'light', 'dark'],
  scheme: ['standard'],
  sidebarPinned: [true, false],
  sort: ['moved', 'name', 'kind'],
  hoverPreview: [true, false],
  hoverSound: [true, false],
  noteFont: ['S', 'M', 'L'],
  noteWidth: ['narrow', 'normal', 'wide'],
  noteInfo: [true, false],
  assetInfo: [true, false],
}

export const screenStart = (plugin: string, id: string): ScreenStart => `screen:${plugin}/${id}`

const pageOf = (v: unknown): StartPage | undefined =>
  typeof v === 'object' && v && 's' in v && typeof v.s === 'string' ? { ...v, s: v.s } : undefined

/** 保存してあったものから、いまの選択肢にある値だけを拾う。 */
const pick = <K extends Picked>(saved: Record<string, unknown>, key: K): Prefs[K] =>
  CHOICES[key].find((c) => c === saved[key]) ?? DEFAULT_PREFS[key]

const sizesOf = (v: unknown): Prefs['cardSizes'] =>
  typeof v === 'object' && v
    ? Object.fromEntries(
        Object.entries(v).flatMap(([k, s]) => (typeof s === 'number' && CARD_SIZES.includes(s) ? [[k, s]] : [])),
      )
    : {}

const read = (): Prefs => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const saved: Record<string, unknown> = typeof raw === 'object' && raw ? { ...raw } : {}
    return {
      start: saved.start === 'last' ? 'last' : (pageOf(saved.start) ?? DEFAULT_PREFS.start),
      newTab: pageOf(saved.newTab) ?? DEFAULT_PREFS.newTab,
      wrap: pick(saved, 'wrap'),
      openLink: pick(saved, 'openLink'),
      theme: pick(saved, 'theme'),
      scheme: typeof saved.scheme === 'string' ? saved.scheme : DEFAULT_PREFS.scheme,
      sidebarPinned: pick(saved, 'sidebarPinned'),
      cardSizes: sizesOf(saved.cardSizes),
      sort: pick(saved, 'sort'),
      hoverPreview: pick(saved, 'hoverPreview'),
      hoverSound: pick(saved, 'hoverSound'),
      noteFont: pick(saved, 'noteFont'),
      noteWidth: pick(saved, 'noteWidth'),
      noteInfo: pick(saved, 'noteInfo'),
      assetInfo: pick(saved, 'assetInfo'),
    }
  } catch {
    return DEFAULT_PREFS
  }
}

const [prefs, setAll] = createSignal<Prefs>(read())

export { prefs }

export const setPrefs = (patch: Partial<Prefs>) => {
  const next = setAll((p) => ({ ...p, ...patch }))
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {}
}

const dark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches

/** いま使っているテーマ。system なら OS に合わせる。 */
export const themeOf = (p: Prefs): 'light' | 'dark' => (p.theme === 'system' ? (dark() ? 'dark' : 'light') : p.theme)

const schemeOf = (p: Prefs) => schemes().find((s) => s.id === p.scheme)

/** いまの本文の背景色。 */
export const paperOf = (p: Prefs) => toHex(colorOf(schemeOf(p), themeOf(p), 'paper'))

export const cardSizeOf = (kind: string): number => prefs().cardSizes[kind] ?? CARD_DEFAULT
export const setCardSize = (kind: string, size: number) =>
  setPrefs({ cardSizes: { ...prefs().cardSizes, [kind]: size } })
/** 段の高さに合わせたカードの隙間（px）。既定の高さで 8 にする */
export const cardGapOf = (size: number) => Math.round((size * 8) / CARD_DEFAULT)

const SCALE = { S: 0.85, M: 1, L: 1.2 } as const
const NOTE_WIDTH = { narrow: 640, normal: 880, wide: 1080 } as const

/** 設定を、ページ全体のテーマと配色と CSS 変数に写す。設定や OS のテーマが変わるたびに呼ぶ。 */
export const applyPrefs = (p: Prefs, root = document.documentElement) => {
  const theme = themeOf(p)
  if (theme === 'light') root.dataset.theme = 'light'
  else delete root.dataset.theme
  applyScheme(schemeOf(p), theme, root)
  root.style.setProperty('--note-scale', String(SCALE[p.noteFont]))
  root.style.setProperty('--note-width', `${NOTE_WIDTH[p.noteWidth]}px`)
}
