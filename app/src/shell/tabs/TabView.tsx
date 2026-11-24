import { Show, children, createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useNav, useViews } from '../../app/services'
import type { Tab } from '../../app/view'
import { MAIN_WIN, type Workspace, splitSpace } from '../../app/workspace'
import { Band } from '../band/Band'
import { BandSlotsProvider } from '../band/PageBar'
import { type PageContext, PageProvider } from '../page'
import { TabSelectionBar } from '../selection/TabSelectionBar'
import { paneWith } from '../split/spaces'
import { liftTab } from './liftTab'
import { inNewTab } from './newTab'
import { PaneHead } from './PaneHead'
import { TabPane } from './TabPane'

export interface TabViewProps {
  tab: Tab
  ws: Workspace
  /** タブの page */
  page: (t: Tab) => JSX.Element
}

/**
 * タブの画面。1 度だけ作り、出す窓の面に動かす。別のウィンドウに出しても作り直さないので、スクロールや入力の途中が残る。
 * For の中に置くと、For が並べ直すときに元の場所に戻されるので、ここでは何も返さない。
 */
export function TabView(props: TabViewProps) {
  const { tab: t, ws } = untrack(() => ({ tab: props.tab, ws: props.ws }))
  const { labelOf } = useViews()
  const { siblingsOf, toSibling } = useNav()
  const rect = () => {
    const s = ws.spaceOf(t)
    return ws.rectOfPane(s, s && paneWith(s, t.id)?.id)
  }
  const shown = () => {
    const s = ws.spaceOf(t)
    const k = ws.winOf(s)
    return (
      !!s && paneWith(s, t.id)?.active === t.id && s === ws.shownSpace(k) && (k === MAIN_WIN || ws.popStages().has(k))
    )
  }
  const host = createMemo(() => ws.hostOfTab(t), { equals: (a, b) => a.doc === b.doc })
  const [meta, setMeta] = createSignal<HTMLElement>()
  const [tools, setTools] = createSignal<HTMLElement>()
  const page: PageContext = {
    tab: t,
    view: () => t.stack().at(-1) ?? { s: 'all' },
    active: () => t === ws.currentTab(),
    open: (v, o) => {
      const to = [...t.stack(), v]
      if (o?.newTab || inNewTab()) ws.openTab(to)
      else t.setStack(to)
    },
    back: () => t.back(),
  }
  const el = children(() => (
    <TabPane
      active={t === ws.currentTab()}
      shown={shown()}
      rect={rect()}
      host={host}
      onFocus={() => ws.currentTab() !== t && ws.setCurrentTab(t)}
      onContextMenu={(e) => ws.openPaneMenu(t, e)}
      head={
        // 分割していないワークスペースではタイトルバーにだけ出し、タブが 1 つだけのペインでは出さない
        <Show when={splitSpace(ws.spaceOf(t)) && (ws.paneOf(t)?.tabs.length ?? 0) > 1 && ws.paneOf(t)}>
          {(p) => <PaneHead {...ws.paneStrip(p())} />}
        </Show>
      }
      bar={
        <Band
          crumbs={t.stack().map(labelOf)}
          canBack={t.stack().length > 1}
          canForward={t.ahead().length > 0}
          onBack={() => t.back()}
          onForward={() => t.forward()}
          onCrumb={(i) => t.setStack(t.stack().slice(0, i + 1))}
          siblings={() => siblingsOf(t, t.stack().length - 1)}
          onSibling={(id) => toSibling(t, t.stack().length - 1, id)}
          metaRef={setMeta}
          toolsRef={setTools}
          onGrab={(e) =>
            liftTab(e, ws.tabEntry(t), {
              onAway: (at) => ws.dragAway(t.id, at),
              onDropAway: (x, y) => ws.dropTab(t.id, x, y),
            })
          }
        />
      }
    >
      <PageProvider value={page}>
        <BandSlotsProvider value={{ meta, tools }}>{props.page(t)}</BandSlotsProvider>
      </PageProvider>
      <TabSelectionBar />
    </TabPane>
  ))
  createEffect(
    () => ({ to: ws.stageOfTab(t), nodes: el.toArray() }),
    ({ to, nodes }) => {
      for (const n of nodes) if (to && n instanceof Node && n.parentNode !== to) to.append(n)
    },
  )
  onCleanup(() => {
    for (const n of el.toArray()) if (n instanceof Element) n.remove()
  })
  return undefined
}
