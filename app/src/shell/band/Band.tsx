import { For, Show } from 'solid-js'
import type { Sibling } from '../../app/navigation'
import { IconButton } from '../../ui/Button/IconButton'
import { useOverlay } from '../overlay'
import styles from './Band.module.css'

export interface BandProps {
  /** 段の名前。最後がいまの page */
  crumbs: string[]
  canBack: boolean
  canForward: boolean
  onBack: () => void
  onForward: () => void
  onCrumb: (i: number) => void
  /** 最後の段を押したときに出す、同じ場所の項目 */
  siblings?: () => Sibling[] | undefined
  onSibling?: (id: string) => void
  /** 見出しの横に、page が件数などを置く所 */
  metaRef?: (el: HTMLElement) => void
  /** 右端に、page が操作を置く所 */
  toolsRef?: (el: HTMLElement) => void
  /** 何もないところを押したとき。タブと同じく、つかんで運べるようにする */
  onGrab?: (e: PointerEvent) => void
}

const CONTROLS = 'button, a, input, select, textarea'

/** page の上の帯。左に戻る・進む、中央にいまの場所、右に page の操作を置く。 */
export function Band(props: BandProps) {
  const overlay = useOverlay()
  const openSiblings = (anchor: HTMLElement) => {
    const list = props.siblings?.()
    if (!list?.length) return
    overlay.menu({
      label: '同じ場所の項目',
      anchor,
      items: list.map((s) => ({
        label: s.label,
        icon: s.icon,
        checked: s.current,
        onSelect: () => props.onSibling?.(s.id),
      })),
    })
  }
  let tools: HTMLElement | undefined
  const grab = (e: PointerEvent) => {
    const t = e.target
    if (!props.onGrab || !(t instanceof Element) || t.closest(CONTROLS) || tools?.contains(t)) return
    props.onGrab(e)
  }
  return (
    <div class={styles.root} onPointerDown={grab}>
      <span class={styles.nav}>
        <IconButton icon="back" label="戻る" disabled={!props.canBack} onClick={() => props.onBack()} />
        <IconButton icon="forward" label="進む" disabled={!props.canForward} onClick={() => props.onForward()} />
      </span>
      <div class={styles.center}>
        <nav class={styles.crumbs} aria-label="現在の場所">
          <For each={props.crumbs}>
            {(c, i) => {
              const last = () => i() === props.crumbs.length - 1
              const menu = () => last() && !!props.siblings?.()?.length
              return (
                <>
                  <Show when={i() > 0}>
                    <span class={styles.sep} aria-hidden="true">
                      /
                    </span>
                  </Show>
                  <button
                    type="button"
                    class={styles.crumb}
                    aria-current={last() ? 'page' : undefined}
                    aria-haspopup={menu() ? 'menu' : undefined}
                    disabled={last() && !menu()}
                    onClick={(e) => (last() ? openSiblings(e.currentTarget) : props.onCrumb(i()))}
                  >
                    {c}
                  </button>
                </>
              )
            }}
          </For>
        </nav>
        <span class={styles.meta} ref={(el) => props.metaRef?.(el)} />
      </div>
      <span
        class={styles.tools}
        ref={(el) => {
          tools = el
          props.toolsRef?.(el)
        }}
      />
    </div>
  )
}
