import { createSignal } from 'solid-js'
import type { IconRef } from '@patchouli/ui'
import type { Pane, Side } from '../../plugins/sdk'
import styles from './side.module.css'

/** スクリプトが足した右の列のペイン。 */
export interface SidePane {
  id: number
  icon: IconRef
  label: string
  body: HTMLElement
}

/** スクリプトに渡す右の列の口と、本体が帯と列を描くときに読むもの。 */
export interface SideHost {
  side: Side
  panes(): SidePane[]
  /** 右の列で出すペイン。undefined は情報。 */
  current(): number | undefined
  /** 右の列で出すものを替える。undefined は情報。 */
  pick(id: number | undefined): void
  /** スクリプトが show で列を開くよう頼んだときに呼ぶ関数を決める。 */
  onOpen(fn: () => void): void
}

/** icon はスクリプトが書いたアイコン名を描けるアイコンにする。 */
export function createSide(icon: (name: string) => IconRef): SideHost {
  let panes: SidePane[] = []
  let current: number | undefined
  let next = 0
  let open: (() => void) | undefined
  // スクリプトは画面を描く途中でペインを足し外しする
  const [version, setVersion] = createSignal(0, { ownedWrite: true })
  const changed = () => setVersion((v) => v + 1)
  const pick = (id: number | undefined) => {
    if (id === current || (id !== undefined && !panes.some((p) => p.id === id))) return
    current = id
    changed()
  }
  const side: Side = {
    add(o): Pane {
      const body = document.createElement('div')
      body.className = styles.body
      const p: SidePane = { id: next++, icon: icon(o.icon), label: o.label, body }
      panes = [...panes, p]
      changed()
      return {
        body,
        show() {
          if (!panes.includes(p)) return
          pick(p.id)
          open?.()
        },
        select: () => pick(p.id),
        remove() {
          if (!panes.includes(p)) return
          panes = panes.filter((x) => x !== p)
          if (current === p.id) current = undefined
          changed()
        },
      }
    },
  }
  return {
    side,
    panes: () => (version(), panes),
    current: () => (version(), current),
    pick,
    onOpen(fn) {
      open = fn
    },
  }
}
