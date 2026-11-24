import { untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useViews } from '../../app/services'
import type { Workspace } from '../../app/workspace'
import type { Host } from '../../window/host'
import { Popout } from '../../window/Popout'
import { TabStrip } from '../tabs/TabStrip'
import type { SidebarSlot } from './Frame'

export interface PopoutWindowProps {
  /** 窓の番号 */
  win: number
  ws: Workspace
  sidebar: (slot: SidebarSlot) => JSX.Element
  sidebarOpen: boolean
  pinned: boolean
  onSidebar: (open: boolean) => void
  /** host はこの窓 */
  onSearch: (host: Host) => void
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
        sidebar={props.sidebar}
        sidebarOpen={props.sidebarOpen}
        pinned={props.pinned}
        onSidebar={props.onSidebar}
        onSearch={() => {
          // 結果はこの窓のタブで開くので、先にこの窓を操作中にする
          const f = ws.tabIn(k)
          if (f) ws.setCurrentTab(f)
          props.onSearch({ win: p.win, doc: p.win.document, main: false })
        }}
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
