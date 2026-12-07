/*
 * 窓全体で受けるキー操作。部品は useKeys で層を置き、どの窓のキーも 1 か所で上の層から順に配る。
 * フォーカスのある要素が先にキーを使い、使わなかったものを層が受ける。ただし、フォーカスのある所より上の層
 * （ページの上に重ねたサイドバーなど）は、要素より先に受ける。ダイアログやポップオーバーの中のキーは、その外の層に渡さない。
 * ダイアログを開いているあいだは、どこにもフォーカスがないときのキーも渡さない。
 */
import { type Accessor, createSignal, onSettled } from 'solid-js'
import { isElement, isHTMLElement, isNode } from './dom'
import { eachHost, useHost } from './host'
import { useActive } from './scope'

/** 層。上の層から順に受ける。page はタブの画面、app は窓全体の操作、overlay は画面に重ねたもの、frame は外郭。 */
export type KeyRank = 'app' | 'page' | 'overlay' | 'frame'

const ORDER: Record<KeyRank, number> = { app: 0, page: 1, overlay: 2, frame: 3 }

export interface KeyOptions {
  /** 既定は page */
  rank?: KeyRank
  /** 受けるか。既定は、page の層では置いた所の画面を操作しているあいだ（useActive）、ほかの層では常に受ける */
  active?: () => boolean
  /** 層の要素。フォーカスがこの中にあるときは、この層より上の層に先に渡さず、中の要素が使わなかったキーだけを受ける */
  root?: () => Element | undefined
  /** root の中で起きたキーだけを受ける */
  inside?: boolean
  /** root の中で起きたキーを、root の外の層に渡さない */
  contain?: boolean
  /** 開いているすべての窓のキーを受ける。既定は置いた所の窓だけ */
  every?: boolean
  /** 入力欄など、フォーカスのある要素がそのキーを使うときも受ける。既定は overlay と frame の層だけ受ける */
  typing?: boolean
}

/** keydown と keyup を受ける。処理したら true を返す。 */
export type KeyHandler = (e: KeyboardEvent) => boolean | void

/** キーと、keydown で呼ぶ関数。キーは「Ctrl Shift P」のように半角スペースで区切り、矢印は ← → ↑ ↓ と書く。false を返すと処理しなかったことにする。 */
export type KeyMap = Record<string, (e: KeyboardEvent) => false | void>

interface Layer {
  order: number
  seq: number
  /** undefined ならすべての窓 */
  win: () => Window | undefined
  active: () => boolean
  root?: () => Element | undefined
  inside: boolean
  contain: boolean
  typing: boolean
  run: KeyHandler
}

const KEY_NAMES: Record<string, string> = {
  '←': 'arrowleft',
  '→': 'arrowright',
  '↑': 'arrowup',
  '↓': 'arrowdown',
  esc: 'escape',
  space: ' ',
}

/** keys（「Ctrl Shift P」の形）が e と一致するか。修飾キーは過不足なく一致させる。 */
export function matchesKeys(keys: string, e: KeyboardEvent) {
  const parts = keys.split(' ')
  const mods = new Set(parts.slice(0, -1))
  const key = (parts.at(-1) ?? '').toLowerCase()
  return (
    mods.has('Ctrl') === (e.ctrlKey || e.metaKey) &&
    mods.has('Shift') === e.shiftKey &&
    mods.has('Alt') === e.altKey &&
    (KEY_NAMES[key] ?? key) === e.key.toLowerCase()
  )
}

const TEXT =
  'input:not([type="button"], [type="checkbox"], [type="radio"], [type="range"], [type="color"], [type="file"], [type="submit"], [type="reset"], [type="image"]), textarea, select'
const MOVES = /^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/
const MOVABLE =
  'input[type="range"], [role="slider"], [role="spinbutton"], [role="listbox"], [role="menu"], [role="menubar"], [role="radiogroup"], [role="tablist"], [role="tree"], [role="treegrid"], [role="grid"]'

/** フォーカスのある要素 target が key を自分で使うか。入力欄はすべてのキーを、スライダーや一覧は矢印などの移動のキーを使う。 */
export function isTyping(target: EventTarget | null, key?: string) {
  if (!isElement(target)) return false
  if ((isHTMLElement(target) && target.isContentEditable) || target.closest(TEXT)) return true
  return !!key && MOVES.test(key) && !!target.closest(MOVABLE)
}

const layers = new Set<Layer>()
let seq = 0

function dispatch(e: KeyboardEvent, win: Window, capture: boolean) {
  // 変換を始める keydown は isComposing にならず、key が Process になる
  if (e.isComposing || e.key === 'Process' || e.defaultPrevented) return
  const t = isNode(e.target) ? e.target : undefined
  const el = isElement(t) ? t : t?.parentElement
  const list = [...layers]
    .filter((l) => (l.win() ?? win) === win && l.active())
    .toSorted((a, b) => b.order - a.order || b.seq - a.seq)
  const within = (l: Layer) => !!t && !!l.root?.()?.contains(t)
  // フォーカスを含む層は入れ子になっているので、内側の層から受ける
  const home = list.filter(within).toSorted((a, b) => {
    const ra = a.root?.()
    const rb = b.root?.()
    return !ra || !rb || ra === rb ? 0 : ra.contains(rb) ? 1 : -1
  })
  const others = list.filter((l) => !l.inside && !within(l))
  let order: Layer[]
  if (el?.closest('dialog[open], :popover-open') || win.document.querySelector('dialog:modal'))
    order = capture ? [] : home
  else {
    const top = Math.max(ORDER.page, ...home.map((l) => l.order))
    order = capture
      ? others.filter((l) => l.order > top)
      : [...home, ...(home.some((l) => l.contain) ? [] : others.filter((l) => l.order <= top))]
  }
  for (const l of order) {
    if (!l.typing && isTyping(e.target, e.key)) continue
    if (l.run(e) !== true) continue
    e.preventDefault()
    if (capture) e.stopPropagation()
    return
  }
}

const [held, setHeld] = createSignal(
  { ctrl: false, shift: false, alt: false },
  { equals: (a, b) => a.ctrl === b.ctrl && a.shift === b.shift && a.alt === b.alt },
)

/** いま押している修飾キー。どの窓で押したものも数え、窓からフォーカスが外れたら離したとみなす。 */
export const heldKeys: Accessor<{ ctrl: boolean; shift: boolean; alt: boolean }> = held

const mods = (e: KeyboardEvent) => setHeld({ ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey })
const release = () => setHeld({ ctrl: false, shift: false, alt: false })

eachHost(({ win }) => {
  const early = (e: KeyboardEvent) => dispatch(e, win, true)
  const late = (e: KeyboardEvent) => dispatch(e, win, false)
  for (const type of ['keydown', 'keyup'] as const) {
    win.addEventListener(type, mods, true)
    win.addEventListener(type, early, true)
    win.addEventListener(type, late)
  }
  win.addEventListener('blur', release)
  return () => {
    for (const type of ['keydown', 'keyup'] as const) {
      win.removeEventListener(type, mods, true)
      win.removeEventListener(type, early, true)
      win.removeEventListener(type, late)
    }
    win.removeEventListener('blur', release)
  }
})

const runMap = (keys: KeyMap, e: KeyboardEvent) => {
  if (e.type !== 'keydown') return false
  for (const [k, f] of Object.entries(keys)) if (matchesKeys(k, e)) return f(e) !== false
  return false
}

/** 窓全体で受けるキー操作の層を置く。置いた部品がなくなると外す。 */
export function useKeys(keys: KeyMap | KeyHandler, o: KeyOptions = {}) {
  const host = useHost()
  const active = useActive()
  const rank = o.rank ?? 'page'
  const layer: Layer = {
    order: ORDER[rank],
    seq: seq++,
    win: o.every ? () => undefined : () => host().win,
    active: o.active ?? (rank === 'page' ? active : () => true),
    root: o.root,
    inside: !!o.inside,
    contain: !!o.contain,
    typing: o.typing ?? ORDER[rank] > ORDER.page,
    run: typeof keys === 'function' ? keys : (e) => runMap(keys, e),
  }
  onSettled(() => {
    layers.add(layer)
    return () => layers.delete(layer)
  })
}
