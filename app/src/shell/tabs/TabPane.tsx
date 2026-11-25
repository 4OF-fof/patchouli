import { type Accessor, createContext, onCleanup, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { type Host, HostProvider, MAIN_HOST } from '../../window/host'
import type { Rect } from '../split/split'
import styles from './TabPane.module.css'

const ActiveContext = createContext<Accessor<boolean>>(() => true)
const ShownContext = createContext<Accessor<boolean>>(() => true)

/** 中の画面が、いま操作しているタブのものか。窓全体で受けるキー操作は、ほかのタブでは受けない。 */
export const useTabActive = () => useContext(ActiveContext)
/** 中の画面が、いま見えているか。分割したときは、操作していないペインも見えている。 */
export const useTabShown = () => useContext(ShownContext)

export interface TabPaneProps {
  active: boolean
  /** 省略したときは active と同じ。 */
  shown?: boolean
  /** 分割したときの場所。全体を 1 とした割合。 */
  rect?: Rect
  onFocus?: () => void
  onContextMenu?: (e: MouseEvent) => void
  /** 置いている窓。タブを別のウィンドウに出すと変わる。 */
  host?: () => Host
  /** 画面の上に置く段（いまの場所など）。 */
  bar?: JSX.Element
  /** bar の上に置くもの（ペインのタブ）。 */
  head?: JSX.Element
  /** 上端の中央に重ね、カーソルを合わせているあいだだけ出すもの（ペインの操作）。 */
  tools?: JSX.Element
  children?: JSX.Element
}

const pct = (v: number) => `${v * 100}%`
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6

/** 窓の左上・右上の角に来るペインの帯に、角に置いたボタンの幅を渡す。 */
const edgesOf = (r: Rect | undefined) => {
  const top = !r || near(r.y, 0)
  return {
    '--edge-start': top && (!r || near(r.x, 0)) ? 'var(--frame-start, 0px)' : '0px',
    '--edge-end': top && (!r || near(r.x + r.w, 1)) ? 'var(--frame-end, 0px)' : '0px',
  }
}

/** 1 つのタブの画面。裏に回っても消さずに隠しておき、スクロールや再生の位置を残す。 */
export function TabPane(props: TabPaneProps) {
  const shown = () => props.shown ?? props.active
  const focus = () => props.onFocus?.()
  let root: HTMLDivElement | undefined
  onCleanup(() => root?.removeEventListener('pointerdown', focus, true))
  return (
    <HostProvider value={() => props.host?.() ?? MAIN_HOST}>
      <ActiveContext value={() => props.active}>
        <ShownContext value={shown}>
          <div
            ref={(el) => {
              root = el
              el.addEventListener('pointerdown', focus, true)
            }}
            class={styles.root}
            data-active={shown()}
            inert={!shown() || undefined}
            style={
              props.rect && {
                left: pct(props.rect.x),
                top: pct(props.rect.y),
                width: pct(props.rect.w),
                height: pct(props.rect.h),
              }
            }
            onContextMenu={(e) => props.onContextMenu?.(e)}
          >
            <div class={styles.top} style={edgesOf(props.rect)}>
              {props.head}
              {props.bar}
            </div>
            <div class={styles.body}>{props.children}</div>
            <div class={styles.tools}>{props.tools}</div>
          </div>
        </ShownContext>
      </ActiveContext>
    </HostProvider>
  )
}
