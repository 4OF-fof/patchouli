import { type Accessor, Show, createContext, createSignal, onSettled, useContext } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'
import styles from './Sidebar.module.css'

/** タブごとに、page がサイドバーの「画面ごとの表示」に描くものを入れておく所。 */
export interface SideSlot {
  /** page が描いたものの入れ物。サイドバーが出しているあいだだけ、その中に動かす */
  el: HTMLElement
  /** 描いている page があるか */
  used: Accessor<boolean>
  /** 描き始める。返り値で描き終える */
  claim: () => () => void
}

export function createSideSlot(): SideSlot {
  const el = document.createElement('div')
  el.className = styles.side
  const [count, setCount] = createSignal(0)
  return {
    el,
    used: () => count() > 0,
    claim: () => {
      setCount((n) => n + 1)
      let done = false
      return () => {
        if (done) return
        done = true
        setCount((n) => n - 1)
      }
    },
  }
}

const Context = createContext<SideSlot | null>(null)

/** page が PageSide で描くものの行き先。タブごとに渡す。 */
export const SideSlotProvider = Context

/** page がサイドバーの「画面ごとの表示」に描くもの。サイドバーのない所（重ねて表示など）では何も出さない。 */
export function PageSide(props: { children?: JSX.Element }) {
  const slot = useContext(Context)
  if (slot) onSettled(() => slot.claim())
  return <Show when={slot}>{(s) => <Portal mount={s().el}>{props.children}</Portal>}</Show>
}
