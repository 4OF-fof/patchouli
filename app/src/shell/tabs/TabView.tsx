import { Show, children, createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { useNav, useViews } from '../../app/services'
import type { Tab } from '../../app/view'
import { MAIN_WIN, type Workspace, splitSpace } from '../../app/workspace'
import { Band } from '../band/Band'
import { BandSlotsProvider } from '../band/PageBar'
import { type PageContext, PageProvider } from '../page'
import { TabSelectionBar } from '../selection/TabSelectionBar'
import { PaneTools } from '../split/PaneTools'
import { paneWith } from '../split/spaces'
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
  const { routeOf, siblingsOf, toSibling } = useNav()
  const route = createMemo(() => routeOf(t.stack()))
  // 前後の項目へ移るときは中身を動かさないよう、画面の種類と深さだけで見る
  const turn = () => `${t.stack().length}:${t.stack().at(-1)?.s ?? ''}`
  const rect = () => {
    const s = ws.spaceOf(t)
    return ws.rectOfPane(s, s && paneWith(s, t.id)?.id)
  }
  // 本体の窓に場所を出しているあいだは、本体の窓のワークスペースを隠す
  const shown = () => {
    if (ws.isPlace(t)) return ws.mainPlace() === t
    const s = ws.spaceOf(t)
    const k = ws.winOf(s)
    return (
      !!s &&
      paneWith(s, t.id)?.active === t.id &&
      s === ws.shownSpace(k) &&
      (k === MAIN_WIN ? !ws.mainPlace() : ws.popStages().has(k))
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
      const into = inNewTab()
      if (typeof into === 'function') into([v])
      else if (o?.newTab || into) ws.openTab(to)
      else t.setStack(to)
    },
    back: () => t.back(),
  }
  const el = children(() => (
    <TabPane
      active={t === ws.currentTab()}
      shown={shown()}
      rect={rect()}
      dim={!!rect() && shown() && t !== ws.currentTab() && ws.spaceOf(ws.currentTab()) === ws.spaceOf(t)}
      host={host}
      turn={turn()}
      onFocus={() => ws.currentTab() !== t && ws.setCurrentTab(t)}
      onContextMenu={(e) => ws.openPaneMenu(t, e)}
      head={
        // 分割していないワークスペースではサイドバーにだけ出し、タブが 1 つだけのペインでは出さない
        <Show when={splitSpace(ws.spaceOf(t)) && (ws.paneOf(t)?.tabs.length ?? 0) > 1 && ws.paneOf(t)}>
          {(p) => <PaneHead {...ws.paneStrip(p())} />}
        </Show>
      }
      tools={
        <Show when={splitSpace(ws.spaceOf(t)) && ws.paneOf(t)}>
          {(p) => (
            <PaneTools
              onAway={(at) => ws.dragPane(p().id, at)}
              onDropAway={(x, y) => ws.dropPane(p().id, x, y)}
              onUnsplit={() => ws.unsplitPane(p().id)}
              onClose={() => ws.closePane(p().id)}
            />
          )}
        </Show>
      }
      bar={
        <Band
          crumbs={route().map(labelOf)}
          onCrumb={(i) => {
            const v = route()[i]
            if (v) page.open(v)
          }}
          siblings={() => siblingsOf(t, t.stack().length - 1)}
          onSibling={(id) => toSibling(t, t.stack().length - 1, id)}
          history={{
            canBack: t.stack().length > 1,
            canForward: t.ahead().length > 0,
            onBack: () => t.back(),
            onForward: () => t.forward(),
          }}
          metaRef={setMeta}
          toolsRef={setTools}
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
