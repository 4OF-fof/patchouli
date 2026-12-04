import { createSignal } from 'solid-js'
import type { Side, SideTab } from '../../plugins/sdk'
import styles from './side.module.css'

/** 右の列の「情報」のタブのキー。 */
export const INFO_TAB = 'info'

/** スクリプトに渡す右の列の口と、本体が列を描くときに読むもの。 */
export interface SideHost {
  side: Side
  /** プラグインのタブ。 */
  tabs(): SideTab[]
  current(): string
  /** 見出しのタブを押したとき。 */
  pick(key: string): void
  /** スクリプトが show で列を開くよう頼んだときに呼ぶ関数を決める。 */
  onOpen(fn: () => void): void
}

export function createSide(): SideHost {
  const body = document.createElement('div')
  body.className = styles.body
  let tabs: SideTab[] = []
  let current = INFO_TAB
  let open: (() => void) | undefined
  const [version, setVersion] = createSignal(0)
  const changed = () => setVersion((v) => v + 1)
  const has = (key: string) => key === INFO_TAB || tabs.some((t) => t.key === key)
  const pick = (key: string) => {
    if (!has(key) || key === current) return
    current = key
    changed()
  }
  const side: Side = {
    body,
    setTabs(list) {
      tabs = list.filter((t) => t.key !== INFO_TAB).map((t) => ({ key: t.key, label: t.label }))
      if (!has(current)) current = INFO_TAB
      changed()
    },
    show(key) {
      pick(key)
      if (has(key)) open?.()
    },
    select: pick,
    current: () => (version(), current),
  }
  return {
    side,
    tabs: () => (version(), tabs),
    current: () => side.current(),
    pick,
    onOpen(fn) {
      open = fn
    },
  }
}
