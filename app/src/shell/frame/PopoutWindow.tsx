import { Show, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Popout, TabGrip } from '@patchouli/frame'
import { useViews } from '../../app/services'
import type { Workspace } from '../../app/workspace'

export interface PopoutWindowProps {
  /** 窓の番号 */
  win: number
  ws: Workspace
  /** タブの画面に重ねて出すもの（重ねて表示など）。 */
  children?: JSX.Element
}

/**
 * タブを出した別のウィンドウ。サイドバーは出さず、左上の角にタブのつまみを置く。
 * タブの画面を置く面を作り、操作したらこの窓のタブを操作中にする。
 */
export function PopoutWindow(props: PopoutWindowProps) {
  const { win: k, ws } = untrack(() => ({ win: props.win, ws: props.ws }))
  const { labelOf, iconOf } = useViews()
  const shown = () => ws.shownSpace(k)
  const p = untrack(() => ws.popped().get(k))
  const top = () => ws.tabIn(k)?.stack().at(-1)
  const title = () => {
    const v = top()
    return v ? labelOf(v) : 'Patchouli'
  }
  return (
    p && (
      <Popout
        win={p.win}
        frame={p.frame}
        title={title()}
        start={
          <Show when={ws.tabIn(k)}>
            {(t) => (
              <TabGrip
                icon={iconOf(top() ?? { s: 'all' })}
                label={title()}
                onAway={(at) => ws.tabStrip(k).onDragAway?.(t().id, at)}
                onDropAway={(x, y) => ws.tabStrip(k).onDropAway?.(t().id, x, y)}
              />
            )}
          </Show>
        }
        onStage={(el) =>
          ws.setPopStages((m) => {
            const n = new Map(m)
            if (el) n.set(k, el)
            else n.delete(k)
            return n
          })
        }
        onFocus={() => {
          const f = ws.tabIn(k)
          if (f && ws.spaceOf(ws.currentTab()) !== shown()) ws.setCurrentTab(f)
        }}
        onClosed={() => ws.dropPopped(k)}
      >
        {ws.paneLayers(shown)}
        {props.children}
      </Popout>
    )
  )
}
