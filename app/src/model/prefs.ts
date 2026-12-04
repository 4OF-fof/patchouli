import { createSignal } from 'solid-js'
import { toHex } from './color'
import { applyScheme, colorOf, schemes } from './colorScheme'

export type Sort = 'moved' | 'name' | 'kind'
/** カードの段の高さ（px）。帯のスライダーでこの段階から選ぶ */
export const CARD_SIZES: readonly number[] = [80, 110, 140, 180, 240]
const CARD_DEFAULT = 140
/** 右の列の幅（px）の範囲と既定。情報の列とプラグインのペインで共通にする */
export const SIDE_WIDTH = { min: 240, max: 640, initial: 350 } as const
/** プラグインが足す画面。プラグインの id と画面の id を / でつなぐ。 */
export type ScreenStart = `screen:${string}`

/** この端末の画面まわりの設定。 */
export interface Prefs {
  /** 起動したときに出すサイドバーの行き先の名前。last なら前に出していたタブか行き先 */
  start: string
  /** 前後の項目への移動で、端まで来たら反対の端に回るか */
  wrap: boolean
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
  /** 右の列の幅（px） */
  sideWidth: number
}

export const DEFAULT_PREFS: Prefs = {
  start: 'all',
  wrap: false,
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
  sideWidth: SIDE_WIDTH.initial,
}

const KEY = 'patchouli.prefs'

type Picked = Exclude<keyof Prefs, 'cardSizes' | 'start' | 'sideWidth'>

const CHOICES: { [K in Picked]: readonly Prefs[K][] } = {
  wrap: [true, false],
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

/** 保存してあったものから、いまの選択肢にある値だけを拾う。 */
const pick = <K extends Picked>(saved: Record<string, unknown>, key: K): Prefs[K] =>
  CHOICES[key].find((c) => c === saved[key]) ?? DEFAULT_PREFS[key]

const sizesOf = (v: unknown): Prefs['cardSizes'] =>
  typeof v === 'object' && v
    ? Object.fromEntries(
        Object.entries(v).flatMap(([k, s]) => (typeof s === 'number' && CARD_SIZES.includes(s) ? [[k, s]] : [])),
      )
    : {}

/** 右の列の幅を範囲に収める。 */
export const clampSide = (w: number) => Math.round(Math.min(Math.max(w, SIDE_WIDTH.min), SIDE_WIDTH.max))

const read = (): Prefs => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const saved: Record<string, unknown> = typeof raw === 'object' && raw ? { ...raw } : {}
    return {
      start: typeof saved.start === 'string' ? saved.start : DEFAULT_PREFS.start,
      wrap: pick(saved, 'wrap'),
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
      sideWidth: Number.isFinite(saved.sideWidth) ? clampSide(Number(saved.sideWidth)) : DEFAULT_PREFS.sideWidth,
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

const [appearance, setAppearance] = createSignal<{ theme: 'light' | 'dark' }>({ theme: 'dark' })

/** 画面に当てているテーマと配色。当て直すたびに変わるので、CSS 変数の色を JS で読む部品はこれに従って読み直す。 */
export { appearance }

/** 設定を、ページ全体のテーマと配色と CSS 変数に写す。設定や OS のテーマが変わるたびに呼ぶ。 */
export const applyPrefs = (p: Prefs, root = document.documentElement) => {
  const theme = themeOf(p)
  if (theme === 'light') root.dataset.theme = 'light'
  else delete root.dataset.theme
  applyScheme(schemeOf(p), theme, root)
  root.style.setProperty('--note-scale', String(SCALE[p.noteFont]))
  root.style.setProperty('--note-width', `${NOTE_WIDTH[p.noteWidth]}px`)
  // 別のウィンドウには、html の属性を MutationObserver が写す。写し終えてから知らせる
  queueMicrotask(() => setAppearance({ theme }))
}
