import { type Accessor, createContext, createSignal, onSettled, useContext } from 'solid-js'
import { type IconRef, matchesKeys, useActive } from '@patchouli/ui'
import type { OpenIn } from './tabs/newTab'

export interface Action {
  id: string
  label: string
  icon?: IconRef
  /** 「Ctrl Shift P」のように半角スペースで区切る。矢印は ← → ↑ ↓ と書く */
  keys?: string
  /** キーでだけ実行する。検索パレットでは実行せず、「キーだけの操作」の段に並べる */
  keyOnly?: boolean
  enabled?: () => boolean
  /** o は開く所。新しいタブから検索して選んだときに渡す。画面を開く操作はそれに従って開く */
  run: (o?: OpenIn) => void
}

interface Entry {
  list: Accessor<Action[]>
  active: Accessor<boolean>
  page: boolean
}

/** 検索パレットとショートカットに出す操作。 */
export function createActions() {
  const [entries, setEntries] = createSignal<Entry[]>([])
  const add = (e: Entry) => {
    setEntries((list) => [...list, e])
    return () => setEntries((list) => list.filter((x) => x !== e))
  }
  /** 操作中の page の操作を先に、全体の操作をあとに並べる。同じ id の全体の操作は page の操作で置き換える */
  const actions = () => {
    const live = entries().filter((e) => e.active())
    const all = [...live.filter((e) => e.page), ...live.filter((e) => !e.page)].flatMap((e) => e.list())
    return all.filter((a, i) => all.findIndex((b) => b.id === a.id) === i)
  }
  /** キー操作の層として受ける */
  const onKey = (e: KeyboardEvent) => {
    if (e.type !== 'keydown') return false
    const a = actions().find((x) => x.keys && matchesKeys(x.keys, e) && (x.enabled?.() ?? true))
    a?.run()
    return !!a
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
  const active = useActive()
  onSettled(() => reg.add({ list, active, page: true }))
}
