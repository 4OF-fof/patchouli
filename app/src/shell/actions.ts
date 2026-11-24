import { type Accessor, createContext, createSignal, onSettled, useContext } from 'solid-js'
import type { IconName } from '../ui/Icon/Icon'
import { useTabActive } from './tabs/TabPane'

export interface Action {
  id: string
  label: string
  icon?: IconName
  /** 「Ctrl Shift P」のように半角スペースで区切る。矢印は ← → ↑ ↓ と書く */
  keys?: string
  /** 帯にボタンとして出す */
  bar?: boolean
  /** キーでだけ実行する。検索パレットでは実行せず、「キーだけの操作」の段に並べる */
  keyOnly?: boolean
  enabled?: () => boolean
  run: () => void
}

interface Entry {
  list: Accessor<Action[]>
  active: Accessor<boolean>
  page: boolean
}

const KEY_NAMES: Record<string, string> = {
  '←': 'arrowleft',
  '→': 'arrowright',
  '↑': 'arrowup',
  '↓': 'arrowdown',
  esc: 'escape',
  space: ' ',
}

const matches = (keys: string, e: KeyboardEvent) => {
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

const ignored = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.isContentEditable || !!t.closest('input, textarea, select, [role="dialog"], [role="menu"]'))

/** 帯のボタン・検索パレット・ショートカットに出す操作。 */
export function createActions() {
  const [entries, setEntries] = createSignal<Entry[]>([])
  const add = (e: Entry) => {
    setEntries((list) => [...list, e])
    return () => setEntries((list) => list.filter((x) => x !== e))
  }
  /** 操作中の page の操作を先に、全体の操作をあとに並べる */
  const actions = () => {
    const live = entries().filter((e) => e.active())
    return [...live.filter((e) => e.page), ...live.filter((e) => !e.page)].flatMap((e) => e.list())
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || ignored(e.target)) return
    const a = actions().find((x) => x.keys && matches(x.keys, e) && (x.enabled?.() ?? true))
    if (!a) return
    e.preventDefault()
    a.run()
  }
  return { add, actions, onKey }
}

export type Actions = ReturnType<typeof createActions>

const Context = createContext<Actions | undefined>(undefined)

export const ActionsProvider = Context

/** page の操作を登録する。そのタブを操作している間だけ効く。 */
export function useActions(list: () => Action[]) {
  const reg = useContext(Context)
  if (!reg) throw new Error('ActionsProvider が置かれていません')
  const active = useTabActive()
  onSettled(() => reg.add({ list, active, page: true }))
}
