import { type Accessor, createContext, createEffect, createMemo, onCleanup, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { enter } from '@patchouli/motion'
import { type Host, HostProvider, MAIN_HOST } from '@patchouli/ui'
import { underPointer } from '../connect'
import type { Rect } from '../split/split'
import styles from './TabPane.module.css'

const ActiveContext = createContext<Accessor<boolean>>(() => true)
const ShownContext = createContext<Accessor<boolean>>(() => true)
const SeenContext = createContext<Accessor<boolean>>(() => true)
const DimContext = createContext<Accessor<boolean>>(() => false)
const FocusContext = createContext<() => void>(() => {})

/** 中の画面が、いま操作しているタブのものか。窓全体で受けるキー操作は、ほかのタブでは受けない。 */
export const useTabActive = () => useContext(ActiveContext)
/** 中の画面が、いま見えているか。分割したときは、操作していないペインも見えている。 */
export const useTabShown = () => useContext(ShownContext)
/** 中の画面が、一度でも見えたか。裏のタブで開いた画面で、大きさや再生を見えてから決めるものを待つのに使う。 */
export const useTabSeen = () => useContext(SeenContext)
/** 分割したときに、操作していないペインとして暗くしているか。 */
export const useTabDim = () => useContext(DimContext)
/** このタブを操作するタブにする。窓の画面の外（画面の下の表示）で押されたときに呼ぶ。 */
export const useTabFocus = () => useContext(FocusContext)

export interface TabPaneProps {
  active: boolean
  /** 省略したときは active と同じ。 */
  shown?: boolean
  /** 分割したときの場所。全体を 1 とした割合。 */
  rect?: Rect
  /** 分割したワークスペースで、操作していないペインか。少し暗くする。 */
  dim?: boolean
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
  /** 中の画面の種類と深さ。見せているあいだに変わったときと、開いてすぐ見せたときに、中身を下からせり上げる。 */
  turn?: string
  /** 帯の下の、中の画面を置く所。通知をその上端に出すときなどに使う。 */
  bodyRef?: (el: HTMLElement) => void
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
  // 渡された式によっては props を読むたびに計算を作るので、memo にしてから渡す。受け取る側が effect の関数の中で読むと、
  // 開発版では計算を作れずに例外になり、本体全体の反応が止まる
  const active = createMemo(() => props.active)
  const shown = createMemo(() => props.shown ?? props.active)
  const seen = createMemo((was?: boolean) => !!was || shown())
  const dim = createMemo(() => !!props.dim)
  const focus = () => props.onFocus?.()
  let root: HTMLDivElement | undefined
  // 画面の下の表示の上では :hover にならないので、カーソルの位置で見る
  const pointed = () => {
    const p = underPointer()
    const r = p && root?.getBoundingClientRect()
    return !!r && p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom
  }
  onCleanup(() => root?.removeEventListener('pointerdown', focus, true))
  let body!: HTMLDivElement
  // 隠していたタブを見せただけでは動かさない。前のタブの中身が消えてから出直すので、ちらついて見える。
  // 開いてすぐ見せたタブは動かす。出すワークスペースが変わるのは少し遅れるので、作ってから処理がひと区切りするまでを開いてすぐとみなす
  let last: string | undefined
  let fresh = true
  setTimeout(() => (fresh = false))
  createEffect(
    () => ({ on: shown(), turn: props.turn ?? '' }),
    ({ on, turn }) => {
      if (!on) {
        last ??= turn
        return
      }
      if (turn !== last || fresh) enter(body, 'rise')
      last = turn
      fresh = false
    },
  )
  return (
    <HostProvider value={() => props.host?.() ?? MAIN_HOST}>
      <ActiveContext value={active}>
        <ShownContext value={shown}>
          <SeenContext value={seen}>
            <DimContext value={dim}>
              <FocusContext value={focus}>
                <div
                  ref={(el) => {
                    root = el
                    el.addEventListener('pointerdown', focus, true)
                  }}
                  class={styles.root}
                  data-active={shown()}
                  data-dim={dim() || undefined}
                  data-pointed={pointed() || undefined}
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
                  <div
                    ref={(el) => {
                      body = el
                      props.bodyRef?.(el)
                    }}
                    class={styles.body}
                  >
                    {props.children}
                  </div>
                  <div class={styles.tools}>{props.tools}</div>
                </div>
              </FocusContext>
            </DimContext>
          </SeenContext>
        </ShownContext>
      </ActiveContext>
    </HostProvider>
  )
}
