import { Show, children, createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Band, BandSlotsProvider, PaneHead, PaneTools, TabPane, paneWith } from '@patchouli/frame'
import { isElement, isNode, isTag } from '@patchouli/ui'
import { useNav, useViews } from '../../app/services'
import { type Tab, sameFamily } from '../../app/view'
import { MAIN_WIN, type Workspace, splitSpace } from '../../app/workspace'
import { placeOfView, usePlaceDrop } from '../carry'
import { type PageContext, PageProvider } from '../page'
import { SoundProvider } from '../sound'
import { TabSelectionBar } from '../selection/TabSelectionBar'
import { openIn } from './newTab'

const bodies = new WeakMap<Tab, HTMLElement>()

const MEDIA_EVENTS = ['play', 'pause', 'ended', 'emptied', 'volumechange'] as const

/** タブの、帯の下の中の画面を置く所。通知をそのペインに出すために使う。 */
export const tabBody = (t: Tab) => bodies.get(t)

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
  const { routeOf, originOf, siblingsOf, toSibling, peek, peekOpen } = useNav()
  const route = createMemo(() => routeOf(t.stack()))
  const origin = createMemo(() => (ws.isDest(t) ? undefined : originOf(t.stack(), t.origin)))
  const crumbs = () => {
    const o = origin()
    const names = route().map(labelOf)
    return o ? [labelOf(o), ...names] : names
  }
  const crumbView = (i: number) => {
    const o = origin()
    return o && i === 0 ? o : route()[o ? i - 1 : i]
  }
  const placeDrop = usePlaceDrop()
  // 前後の項目へ移るときは中身を動かさないよう、画面の種類と深さだけで見る
  const turn = () => `${t.stack().length}:${t.stack().at(-1)?.s ?? ''}`
  const rect = () => ws.rectOf(t)
  // 本体の窓に行き先を出しているあいだは、本体の窓のワークスペースを隠す
  const shown = () => {
    if (ws.isDest(t)) return ws.shownDest(t)
    const s = ws.spaceOf(t)
    const k = ws.winOf(s)
    return (
      !!s &&
      paneWith(s, t.id)?.active === t.id &&
      s === ws.shownSpace(k) &&
      (k === MAIN_WIN ? !ws.mainDest() : ws.popStages().has(k))
    )
  }
  const host = createMemo(() => ws.hostOfTab(t))
  const [meta, setMeta] = createSignal<HTMLElement>()
  const [tools, setTools] = createSignal<HTMLElement>()
  // Peek は新しく開いたタブとして扱い、出しているあいだは下のタブを操作しない
  const active = () => t === ws.currentTab() && !peek()
  const page: PageContext = {
    tab: t,
    view: () => t.stack().at(-1) ?? { s: 'all' },
    active,
    open: (v, o) =>
      openIn(
        o,
        v,
        (vs) => ws.openTab([...t.stack(), ...vs]),
        () => (sameFamily(t.stack().at(-1), v) ? t.setStack([...t.stack(), v]) : peekOpen(v)),
      ),
    back: () => t.back(),
  }
  const toCrumb = (i: number) => {
    const o = origin()
    if (o && i === 0) return ws.backToDest(t, o)
    const v = crumbView(i)
    if (v) page.open(v)
  }
  const el = children(() => (
    <TabPane
      active={active()}
      shown={shown()}
      rect={rect()}
      dim={!!rect() && shown() && t !== ws.currentTab() && ws.together(ws.currentTab(), t)}
      host={host}
      turn={turn()}
      bodyRef={(b) => bodies.set(t, b)}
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
          crumbs={crumbs()}
          onCrumb={toCrumb}
          crumbDrop={(i) => {
            const v = crumbView(i)
            const place = v && placeOfView(v)
            return place && placeDrop(place, i < crumbs().length - 1 ? () => toCrumb(i) : undefined)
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
      <SoundProvider value={t.sound}>
        <PageProvider value={page}>
          <BandSlotsProvider value={{ meta, tools }}>{props.page(t)}</BandSlotsProvider>
        </PageProvider>
      </SoundProvider>
      <TabSelectionBar />
    </TabPane>
  ))
  // タブの中の映像と音声は、鳴っているあいだタブに知らせる。play は泡立たないので根で捕まえ、
  // そのあとの知らせは要素に付けて受ける（外されて止まったときの pause は根まで届かない）
  const heard = new WeakSet<HTMLMediaElement>()
  const hear = (e: Event) => {
    const m = e.target
    if (!isTag(m, 'video') && !isTag(m, 'audio')) return
    t.sound(m, m.isConnected && !m.paused && !m.ended && !m.muted && m.volume > 0)
    if (heard.has(m)) return
    heard.add(m)
    for (const k of MEDIA_EVENTS) m.addEventListener(k, hear)
  }
  createEffect(
    () => el.toArray(),
    (nodes) => {
      for (const n of nodes) if (isElement(n)) n.addEventListener('play', hear, true)
      return () => {
        for (const n of nodes) if (isElement(n)) n.removeEventListener('play', hear, true)
      }
    },
  )
  createEffect(
    () => ({ to: ws.stageOfTab(t), nodes: el.toArray() }),
    ({ to, nodes }) => {
      for (const n of nodes) if (to && isNode(n) && n.parentNode !== to) to.append(n)
    },
  )
  onCleanup(() => {
    bodies.delete(t)
    for (const n of el.toArray()) if (isElement(n)) n.remove()
  })
  return undefined
}
