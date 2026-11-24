import { untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useViews } from '../../app/services'
import type { Workspace } from '../../app/workspace'
import { Popout } from '../../window/Popout'
import { TabStrip } from '../tabs/TabStrip'
import type { SidebarSlot } from './Frame'

export interface PopoutWindowProps {
  /** 窓の番号 */
  win: number
  ws: Workspace
  sidebar: (slot: SidebarSlot) => JSX.Element
  sidebarOpen: boolean
  onSidebar: (open: boolean) => void
}

/** タブを出した別のウィンドウ。上の列とタブの画面を置く面を作り、操作したらこの窓のタブを操作中にする。 */
export function PopoutWindow(props: PopoutWindowProps) {
  const { win: k, ws } = untrack(() => ({ win: props.win, ws: props.ws }))
  const { labelOf } = useViews()
  const shown = () => ws.shownSpace(k)
  const p = untrack(() => ws.popped().get(k))
  const title = () => {
    const f = ws.tabIn(k)
    return f ? labelOf(f.stack().at(-1) ?? { s: 'all' }) : 'Patchouli'
  }
  return (
    p && (
      <Popout
        win={p.win}
        frame={p.frame}
        title={title()}
        tabs={<TabStrip {...ws.tabStrip(k)} />}
        history={ws.historyIn(k)}
        sidebar={props.sidebar}
        sidebarOpen={props.sidebarOpen}
        onSidebar={props.onSidebar}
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
      </Popout>
    )
  )
}
