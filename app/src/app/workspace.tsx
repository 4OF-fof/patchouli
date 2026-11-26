import type { Window as TauriWindow } from '@tauri-apps/api/window'
import { Show, createEffect, createMemo, createSignal, flush } from 'solid-js'
import type { SavedTabs } from '../backend'
import type { ToastLevel } from '../ui/Toast/toaster'
import type { IconName } from '../ui/Icon/Icon'
import { type DockAt, dockOn, within } from '../shell/split/dock'
import { PaneHint, type PaneMove } from '../shell/split/PaneMenu'
import { Seams } from '../shell/split/Seams'
import {
  type PaneDir,
  type Rect,
  type SplitSide,
  leaves,
  neighborOf,
  parseSplit,
  rectsOf,
  savedSplit,
} from '../shell/split/split'
import {
  type Pane,
  type Space,
  activated,
  besideAll,
  besidePane,
  intoPane,
  isSplit,
  movedInPane,
  paneBeside,
  panesOf,
  paneWith,
  resizedIn,
  soleSpace,
  spread,
  tabsOf,
  withoutTab,
} from '../shell/split/spaces'
import { type Into, asNewTab } from '../shell/tabs/newTab'
import type { TabAction } from '../shell/tabs/TabMenu'
import type { TabEntry, TabStripProps } from '../shell/tabs/TabStrip'
import type { TabSlots } from '../shell/tabs/row'
import { prefs } from '../model/prefs'
import { nextPopout } from '../window/controls'
import { type Host, MAIN_HOST } from '../window/host'
import { viewportOf } from '../window/viewport'
import { type Tab, type View, recordOf, sameView } from './view'

const PANE_DIRS: PaneDir[] = ['left', 'right', 'up', 'down']
const ALL: Rect = { x: 0, y: 0, w: 1, h: 1 }
const BLANK: View = { s: 'blank' }
/** 新しいタブの空の段は、ほかの画面を開いたら外す。 */
const opened = (vs: View[]) => (vs.length > 1 && vs[0]?.s === 'blank' ? vs.slice(1) : vs)
export const splitSpace = (s: Space | undefined) => (s && isSplit(s) ? s : undefined)
/** 本体の窓の番号。別のウィンドウは、これより大きい番号にする。 */
export const MAIN_WIN = 0

export type Workspace = ReturnType<typeof createWorkspace>
/** 別のウィンドウ。frame はデスクトップでの、その窓。 */
interface Popped {
  win: Window
  frame?: Promise<TauriWindow | null>
}
/** 右クリックしても、ペインを動かすメニューを出さないところ。 */
const NOT_EMPTY =
  'input, textarea, select, button, a, [role="button"], [role="menuitem"], [contenteditable="true"], img, video, audio, canvas, iframe'

export interface WorkspaceDeps {
  /** 起動したときに出す場所。key は場所の名前。 */
  start?: { key: string; view: View }
  /** 本体の窓のタブがなくなり、それまでに出した場所もないときに出す場所。 */
  home: () => { key: string; view: View } | undefined
  /** 新しいタブを開くとき。選んだ画面を into で新しいタブに開く。 */
  onNew: (into: Into) => void
  labelOf: (v: View) => string
  iconOf: (v: View) => IconName
  notify: (message: string, level: ToastLevel) => void
  /** タブを閉じたとき。 */
  onTabGone: (id: number) => void
}

/** タブ・ペイン・ワークスペースと、タブを出す別のウィンドウ。 */
export function createWorkspace(d: WorkspaceDeps) {
  const { onNew, labelOf, iconOf, notify, onTabGone } = d
  let tabSeq = 0
  // タブは、ワークスペースのペインから id で引く
  const pool = new Map<number, Tab>()
  const makeTab = (views: View[] = [BLANK], from?: Tab): Tab => {
    const [stack, setRawStack] = createSignal(opened(views))
    const [ahead, setAhead] = createSignal<View[]>([])
    // 段を戻っただけなら、外れた段を進む先に取っておく。ほかの画面を開いたら捨てる
    const setStack = (next: View[]) => {
      const now = stack()
      const s = opened(next)
      if (s === now) return
      const kept = s.length <= now.length && s.every((v, i) => v === now[i])
      setAhead(kept ? [...now.slice(s.length), ...ahead()] : [])
      setRawStack(s)
    }
    const t: Tab = {
      id: tabSeq++,
      stack,
      setStack,
      ahead,
      back: () => {
        if (stack().length > 1) setStack(stack().slice(0, -1))
      },
      forward: () => {
        const [next, ...rest] = ahead()
        if (!next) return
        setRawStack([...stack(), next])
        setAhead(rest)
      },
      from,
    }
    pool.set(t.id, t)
    return t
  }

  let spaceSeq = 0
  let paneSeq = 0
  const nextSpace = () => spaceSeq++
  const nextPane = () => paneSeq++
  /** t だけを置くワークスペース。win の窓に出す。 */
  const spaceFor = (t: Tab, win = MAIN_WIN): Space => {
    const s = soleSpace(nextSpace(), nextPane(), [t.id])
    return win === MAIN_WIN ? s : { ...s, win }
  }
  const startTab = makeTab()
  // ワークスペースの並び。窓ごとのタブの列には、その窓に出すものをこの順に並べる
  const [spaces, setRawSpaces] = createSignal<Space[]>([spaceFor(startTab)])
  const setSpaces = (list: Space[]) =>
    setRawSpaces(spread(list, (tab, from) => ({ ...soleSpace(nextSpace(), nextPane(), [tab]), win: from.win })))
  const tabs = createMemo(() => spaces().flatMap((s) => tabsOf(s).flatMap((id) => pool.get(id) ?? [])))
  const spaceByTab = createMemo(() => new Map(spaces().flatMap((s) => tabsOf(s).map((id) => [id, s] as const))))
  const spaceOf = (t: Tab) => spaceByTab().get(t.id)
  const paneOf = (t: Tab) => {
    const s = spaceOf(t)
    return s ? paneWith(s, t.id) : undefined
  }
  const spaceById = (id: number) => spaces().find((s) => s.id === id)
  // サイドバーの場所。タブの列には入れず、場所ごとに画面を 1 つ持って、本体の窓のワークスペースの代わりに出す
  const placeKeys = new Map<number, string>()
  const placeByKey = new Map<string, Tab>()
  /** 場所の画面を view で作り直す。 */
  const placeReset = new Map<string, (view: View) => void>()
  const isPlace = (t: Tab | undefined) => !!t && placeKeys.has(t.id)
  /** 場所の画面。中から開いたものは、場所の段を外して新しいタブにし、本体の窓のタブの列の末尾に出す。 */
  const newPlace = (key: string, view: View) => {
    const t = makeTab([view])
    const own = t.setStack
    placeReset.set(key, (v) => own([v]))
    t.setStack = (s) => {
      const rest = sameView(s[0], t.stack()[0]) ? s.slice(1) : s
      if (s === t.stack() || !rest.length) return
      const n = makeTab(rest)
      setSpaces([...spaces(), spaceFor(n)])
      setCurrentTab(n)
    }
    placeKeys.set(t.id, key)
    placeByKey.set(key, t)
    return t
  }
  const firstPlace = d.start && newPlace(d.start.key, d.start.view)
  const [placeTabs, setPlaceTabs] = createSignal<Tab[]>(firstPlace ? [firstPlace] : [])
  /** 本体の窓に出している場所。 */
  const [mainPlace, setMainPlace] = createSignal(firstPlace)
  /** 最後に出した場所。本体の窓のタブがなくなったら、ここに戻る。 */
  const [lastPlace, setLastPlace] = createSignal(firstPlace)
  const placeKey = () => {
    const t = mainPlace()
    return t && placeKeys.get(t.id)
  }
  // いま操作しているタブ。別のウィンドウにあるタブのこともある
  const [currentTab, setCurrentTab] = createSignal(firstPlace ?? startTab)
  // 操作するタブは、そのペインで出す
  createEffect(
    () => currentTab(),
    (t) => {
      const p = paneOf(t)
      if (p && p.active !== t.id) setSpaces(activated(spaces(), t.id))
    },
  )
  // 別のウィンドウ。本体の窓と同じくサイドバーにタブを並べ、ワークスペースの win でどの窓に出すかを決める。
  // 面は、窓の中身ができてから入る
  const [popped, setPopped] = createSignal<ReadonlyMap<number, Popped>>(new Map())
  const [popStages, setPopStages] = createSignal<ReadonlyMap<number, HTMLElement>>(new Map())
  const [mainStage, setMainStage] = createSignal<HTMLElement>()
  let winSeq = MAIN_WIN + 1
  /** ワークスペースを出している窓。閉じた窓のものは、本体の窓に出す。 */
  const winOf = (s: Space | undefined) => (s?.win !== undefined && popped().has(s.win) ? s.win : MAIN_WIN)
  const isAway = (s: Space | undefined) => winOf(s) !== MAIN_WIN
  const spacesIn = (k: number) => spaces().filter((s) => winOf(s) === k)
  // 窓ごとに出しているワークスペース。操作しているタブがほかの窓にあるあいだは、前のものを出しておく
  const [shownIds, setShownIds] = createSignal<ReadonlyMap<number, number>>(new Map())
  createEffect(
    () => spaceOf(currentTab()),
    (s) => {
      if (s) setShownIds((m) => new Map(m).set(winOf(s), s.id))
    },
  )
  const shownSpace = (k: number) => {
    const here = spacesIn(k)
    return here.find((s) => s.id === shownIds().get(k)) ?? here[0]
  }
  const mainSpace = createMemo(() => shownSpace(MAIN_WIN))
  createEffect(
    () => currentTab(),
    (t) => {
      if (isPlace(t)) {
        setMainPlace(t)
        setLastPlace(t)
      } else if (!isAway(spaceOf(t))) setMainPlace(undefined)
    },
  )
  const makePlace = (key: string, view: View) => {
    const t = newPlace(key, view)
    setPlaceTabs([...placeTabs(), t])
    return t
  }
  /** 場所を出す。初めてなら view で作る。fresh なら、すでにある場所も view で作り直す。 */
  const showPlace = (key: string, view: View, fresh = false) => {
    const t = placeByKey.get(key)
    if (t && fresh) placeReset.get(key)?.(view)
    setCurrentTab(t ?? makePlace(key, view))
  }
  /** 本体の窓のタブがなくなったときに戻る場所。 */
  const backPlace = () => {
    const last = lastPlace()
    if (last) return last
    const h = d.home()
    return h && (placeByKey.get(h.key) ?? makePlace(h.key, h.view))
  }
  // ワークスペースの名前と、選び直したときに操作するタブに、最後に操作したタブを使うため、操作した順を覚えておく
  const [seen, setSeen] = createSignal<ReadonlyMap<number, number>>(new Map())
  let seenSeq = 0
  createEffect(
    () => currentTab().id,
    (id) => {
      setSeen((m) => new Map(m).set(id, ++seenSeq))
    },
  )
  const faceIn = (s: Space) => tabsOf(s).reduce((a, b) => ((seen().get(b) ?? 0) > (seen().get(a) ?? 0) ? b : a))
  const faceTab = (s: Space | undefined) => (s ? pool.get(faceIn(s)) : undefined)
  const rectsBySpace = createMemo(
    () =>
      new Map(
        spaces()
          .filter(isSplit)
          .map((s) => [s.id, rectsOf(s.tree)]),
      ),
  )
  const rectOfPane = (s: Space | undefined, pane: number | undefined) =>
    s && pane !== undefined ? rectsBySpace().get(s.id)?.get(pane) : undefined
  const stack = () => currentTab().stack()
  const setStack = (s: View[]) => currentTab().setStack(s)
  const eachStack = (f: (s: View[]) => View[]) => {
    for (const t of tabs()) t.setStack(f(t.stack()))
  }
  /**
   * list に本体の窓に出すワークスペースがなければ、空のタブを 1 つ作って足す。opened は、いま開いた別のウィンドウ。
   * 空のタブは画面に出さず、本体の窓には最後に出した場所を出す
   */
  const keepMain = (list: Space[], opened?: number) => {
    const main = list.filter((s) => !isAway(s) && !(opened !== undefined && s.win === opened))
    coverMain(main)
    return main.length ? list : [...list, spaceFor(makeTab())]
  }
  // 新しいタブは、分割したワークスペースなら操作しているペインの裏に、分割していないものならタブの列のすぐ後ろに開く。
  // 同じタブから続けて開いたものは、開いた順に並べる。別のウィンドウにはタブの列がないので、本体の窓の末尾に開く。
  // 場所から開いたものは、場所の段を外して本体の窓の末尾に開く
  const openTab = (views: View[]) => {
    const cur = currentTab()
    const base = isPlace(cur) ? cur.stack()[0] : undefined
    const t = makeTab(base && views.length > 1 && sameView(views[0], base) ? views.slice(1) : views, cur)
    const s = spaceOf(cur)
    const p = paneOf(cur)
    if (!s || !p || (isAway(s) && !isSplit(s))) {
      setSpaces([...spaces(), spaceFor(t)])
      return
    }
    if (!isSplit(s)) {
      const list = spaces()
      let at = list.indexOf(s) + 1
      while (list[at] && !isSplit(list[at]) && pool.get(tabsOf(list[at])[0] ?? -1)?.from === cur) at++
      setSpaces(list.toSpliced(at, 0, spaceFor(t)))
      return
    }
    let after = cur.id
    for (const id of p.tabs.slice(p.tabs.indexOf(cur.id) + 1)) {
      if (pool.get(id)?.from !== cur) break
      after = id
    }
    setSpaces(intoPane(spaces(), p.id, t.id, after, false))
  }
  /** 本体の窓のタブがなくなったときに置いておく、空のタブ。画面には出さない。 */
  const isBlank = (t: Tab | undefined) => !!t && t.stack().length === 1 && t.stack()[0]?.s === 'blank'
  /** 空のタブだけを置いたワークスペース。タブの列には並べない。 */
  const blankSpace = (s: Space) => !isSplit(s) && tabsOf(s).length === 1 && isBlank(pool.get(tabsOf(s)[0] ?? -1))
  const realSpace = (s: Space) => !blankSpace(s)
  /** 本体の窓のワークスペース main が空のタブだけなら、最後に出した場所を出す。 */
  const coverMain = (main: Space[]) => {
    if (!mainPlace() && main.every(blankSpace)) setMainPlace(backPlace())
  }
  /** 本体の窓で次に出すもの。出している場所、出しているワークスペースのタブ、最後に出した場所の順に探し、空のタブは出さない。 */
  const mainNext = (here: Space[]) => {
    const real = here.filter(realSpace)
    return (
      mainPlace() ??
      faceTab(real.find((x) => x.id === shownIds().get(MAIN_WIN)) ?? real[0]) ??
      backPlace() ??
      faceTab(here[0])
    )
  }
  /** 本体の窓のタブの列の末尾に、views を開いた新しいタブを開く。並べていない空のタブがあれば、それに開く。 */
  const addSpace = (views: View[]) => {
    const old = spacesIn(MAIN_WIN).find(blankSpace)
    const reused = old && faceTab(old)
    if (old && reused) {
      reused.setStack(views)
      setSpaces([...spaces().filter((s) => s !== old), old])
      setCurrentTab(reused)
      return
    }
    const t = makeTab(views)
    setSpaces([...spaces(), spaceFor(t)])
    setCurrentTab(t)
  }
  const paneById = (pane: number) =>
    spaces()
      .flatMap((s) => s.panes)
      .find((x) => x.id === pane)
  const addInPane = (pane: number, views: View[]) => {
    const t = makeTab(views)
    setSpaces(intoPane(spaces(), pane, t.id, paneById(pane)?.active))
    setCurrentTab(t)
  }
  const closeTab = (id: number) => {
    const t = pool.get(id)
    const s = t && spaceOf(t)
    if (!t || !s) return
    onTabGone(id)
    const pane = paneWith(s, id)?.id
    const k = winOf(s)
    const at = spacesIn(k).filter(realSpace).indexOf(s)
    let next = withoutTab(spaces(), id)
    const left = next.find((x) => x.id === s.id)
    const near = next.filter((x) => winOf(x) === k && realSpace(x))
    const here = next.filter((x) => !isAway(x))
    if (!here.length) {
      const own = spaceFor(makeTab())
      next = [...next, own]
      here.push(own)
    }
    // 次に操作するのは、同じペインで次に出すタブ。ペインがなくなったら同じワークスペースのもの、
    // それもなければ同じ窓の近くのワークスペースのもの。窓が空になったら、本体の窓のもの
    const after =
      pool.get(left?.panes.find((p) => p.id === pane)?.active ?? -1) ??
      faceTab(left) ??
      faceTab(near[Math.min(at, near.length - 1)]) ??
      mainNext(here)
    setSpaces(next)
    if (currentTab() === t && after) setCurrentTab(after)
    else coverMain(here)
    pool.delete(id)
  }
  /** ワークスペースを before の前に動かす。 */
  const moveSpace = (id: number, before: number | undefined) => {
    const s = spaceById(id)
    if (!s) return
    const rest = spaces().filter((x) => x !== s)
    const at = before === undefined ? rest.length : rest.findIndex((x) => x.id === before)
    if (at >= 0) setSpaces(rest.toSpliced(at, 0, s))
  }
  /**
   * id のタブを、target のペインの side の側に新しいペインを作って並べる。
   * whole なら、target のペインのあるワークスペースの全体の side の側に並べる
   */
  const dock = (id: number, target: number, side: PaneDir, whole = false) => {
    const t = pool.get(id)
    if (!t) return
    setSpaces(keepMain((whole ? besideAll : besidePane)(spaces(), target, id, side, nextPane())))
    setCurrentTab(t)
  }
  /** 落としても何も変わらないところ。タブが 1 つだけのもとのペインの横。 */
  const useless = (id: number, at: DockAt) => {
    const t = pool.get(id)
    const p = t && paneOf(t)
    return !at.whole && p?.id === at.pane && p.tabs.length === 1
  }
  /** 別のウィンドウのタブを、本体の窓のタブの列の末尾に戻す。 */
  const back = (id: number, whole = false) => apart(id, MAIN_WIN, spacesIn(MAIN_WIN).length, whole)
  /** 別のウィンドウを開く。大きさは本体の窓に合わせ、at があれば、その画面の上の位置に置く。 */
  const openPopup = (at?: { x: number; y: number }) => {
    const w = Math.round(innerWidth * 0.6)
    const h = Math.round(innerHeight * 0.7)
    const pos = at ? `,left=${Math.round(at.x - w / 2)},top=${Math.round(at.y - 12)}` : ''
    // 開く前から label を待つ。デスクトップでは、開いた順に届く
    const frame = nextPopout()
    const win = window.open('', '', `popup,width=${w},height=${h}${pos}`)
    if (!win) notify('別のウィンドウを開けませんでした', 'error')
    return win ? { win, frame } : undefined
  }
  /**
   * id のタブを、新しい別のウィンドウに出す。whole なら、そのタブのあるワークスペースごと出す。
   * すでに別のウィンドウにそれだけを出しているときは、何もしない
   */
  const openWindow = (id: number, at?: { x: number; y: number }, whole = false) => {
    const t = pool.get(id)
    const s = t && spaceOf(t)
    if (!t || (s && isAway(s) && spacesIn(winOf(s)).length === 1 && (whole || tabsOf(s).length === 1))) return
    popWith(
      at,
      (k) =>
        whole && s
          ? [...spaces().filter((x) => x !== s), { ...s, win: k }]
          : [...withoutTab(spaces(), id), spaceFor(t, k)],
      t,
    )
  }
  /** 別のウィンドウを開き、place で作った並びにして、t を操作する。place は開いた窓の番号を受け取る。 */
  const popWith = (at: { x: number; y: number } | undefined, place: (k: number) => Space[], t: Tab) => {
    const p = openPopup(at)
    if (!p) return
    const k = winSeq++
    setPopped((m) => new Map(m).set(k, p))
    setSpaces(keepMain(place(k), k))
    setCurrentTab(t)
  }
  /** ペインのタブを抜いた並びと、それを入れたワークスペース。分割していないワークスペースに置くと、タブは 1 つずつに分かれる。 */
  const liftPane = (p: Pane, k: number) => ({
    rest: p.tabs.reduce(withoutTab, spaces()),
    own: { ...soleSpace(nextSpace(), nextPane(), p.tabs), win: k === MAIN_WIN ? undefined : k },
  })
  /** 選んだ画面を、新しい別のウィンドウに開く。 */
  const openNewWindow = () => onNew((views) => openWindow(makeTab(views).id))
  // 窓を閉じたら、中のタブも閉じる。操作していたタブがそこにあったら、本体の窓に出しているものに移る
  const dropPopped = (k: number) => {
    const ids = new Set(spaces().flatMap((s) => (s.win === k ? tabsOf(s) : [])))
    let rest = spaces().filter((s) => s.win !== k)
    const here = rest.filter((s) => !isAway(s))
    if (ids.size && !here.length) {
      const own = spaceFor(makeTab())
      rest = [...rest, own]
      here.push(own)
    }
    const after = ids.has(currentTab().id) ? mainNext(here) : undefined
    if (ids.size) setRawSpaces(rest)
    if (after) setCurrentTab(after)
    for (const id of ids) {
      onTabGone(id)
      pool.delete(id)
    }
    setPopped((m) => new Map([...m].filter(([x]) => x !== k)))
    setPopStages((m) => new Map([...m].filter(([x]) => x !== k)))
  }
  // ワークスペースがすべてなくなった窓は閉じる
  createEffect(
    () => {
      const used = new Set(spaces().map(winOf))
      return [...popped().keys()].filter((k) => !used.has(k))
    },
    (gone) => gone.forEach(dropPopped),
  )
  const hostOfTab = (t: Tab): Host => {
    const k = winOf(spaceOf(t))
    const w = popStages().has(k) ? popped().get(k)?.win : undefined
    return w ? { win: w, doc: w.document, main: false } : MAIN_HOST
  }
  const stageOfTab = (t: Tab) => {
    const s = spaceOf(t)
    if (!s) return isPlace(t) ? mainStage() : undefined
    return isAway(s) ? popStages().get(winOf(s)) : mainStage()
  }
  // ペインを動かすときやタブを落とすときに、行き先に重ねる印
  const [paneHint, setPaneHint] = createSignal<{ space: number; rect: Rect }>()
  const hintOfPane = (space: number, pane: number) => {
    const rect = rectOfPane(spaceById(space), pane)
    return rect && { space, rect }
  }
  /** 画面の上の位置にある窓。別のウィンドウが重なっていたら、そちらを先に見る。 */
  const winAt = (x: number, y: number): [number, Window] | undefined => {
    for (const [k, p] of popped()) if (within(p.win, x, y)) return [k, p.win]
    return within(window, x, y) ? [MAIN_WIN, window] : undefined
  }
  const stageIn = (k: number) => (k === MAIN_WIN ? mainStage() : popStages().get(k))
  /**
   * 画面の上の位置に落としたときの先。ペインの中央は、別のウィンドウのタブを本体の窓に戻すときだけ使う。
   * whole ならワークスペースごと運んでいるので、ペインの横には並べない。pane はペインごと運んでいるときの、そのペイン。
   * 本体の窓に場所を出しているあいだは、ペインの横には並べず、全体を戻す先にする
   */
  const dockAt = (id: number, x: number, y: number, whole = false, pane?: number): DockAt | undefined => {
    const w = winAt(x, y)
    const st = w && stageIn(w[0])
    const s = w && shownSpace(w[0])
    const at = w && st && s ? dockOn(w[1], st, s, x, y) : undefined
    const t = pool.get(id)
    if (!w || !at || !t) return undefined
    const away = w[0] === MAIN_WIN && isAway(spaceOf(t))
    if (w[0] === MAIN_WIN && mainPlace()) return away ? { space: at.space, pane: at.pane, hint: ALL } : undefined
    if (!at.side) return away ? at : undefined
    if (pane !== undefined) return !at.whole && at.pane === pane ? undefined : at
    return whole || useless(id, at) ? undefined : at
  }
  const outside = (x: number, y: number) => !winAt(x, y)
  // 窓ごとのサイドバーのタブの列。ペインのタブを運んでくると、独立したタブとして入れる
  const [slotsOf, setSlotsOf] = createSignal<ReadonlyMap<number, TabSlots>>(new Map())
  const slotsIn = (k: number) => (s: TabSlots | undefined) =>
    setSlotsOf((m) => {
      const n = new Map(m)
      if (s) n.set(k, s)
      else n.delete(k)
      return n
    })
  /** 画面の上の位置が窓のタブの列の上なら、その窓と、そこで離したときに入る番号。 */
  const slotAt = (x: number, y: number) => {
    const w = winAt(x, y)
    const s = w && slotsOf().get(w[0])
    if (!w || !s) return undefined
    const v = viewportOf(w[1])
    const i = s.slotAt(x - v.x, y - v.y)
    return i === undefined ? undefined : { win: w[0], at: i, slots: s }
  }
  /**
   * id のタブを、同じワークスペースのほかのタブから分けて、k の窓のタブの列の at 番目に独立したタブとして入れる。
   * タブが 1 つだけのワークスペースと whole のときは、そのワークスペースごと動かす
   */
  const apart = (id: number, k: number, at: number, whole = false) => {
    const t = pool.get(id)
    const s = t && spaceOf(t)
    if (!t || !s) return
    const before = spacesIn(k)[at]
    const lone = whole || tabsOf(s).length === 1
    if (lone && before === s) return
    const rest = lone ? spaces().filter((x) => x !== s) : withoutTab(spaces(), id)
    const own = lone ? { ...s, win: k === MAIN_WIN ? undefined : k } : spaceFor(t, k)
    putIn(rest, own, k, before)
    setCurrentTab(t)
  }
  /** own を、rest の k の窓のワークスペースのうち before の前に入れる。before がなければ、その窓の末尾。 */
  const putIn = (rest: Space[], own: Space, k: number, before: Space | undefined) => {
    const last = rest.findLastIndex((x) => winOf(x) === k)
    const i = before ? rest.findIndex((x) => x.id === before.id) : last < 0 ? rest.length : last + 1
    setSpaces(keepMain(rest.toSpliced(i < 0 ? rest.length : i, 0, own)))
  }
  /** ペインのタブを、k の窓のタブの列の at 番目に入れる。 */
  const apartPane = (p: Pane, k: number, at: number) => {
    const before = spacesIn(k)[at]
    const { rest, own } = liftPane(p, k)
    putIn(rest, own, k, before)
    const t = pool.get(p.active)
    if (t) setCurrentTab(t)
  }
  /** ペインを分割から外し、そのタブを同じ窓のタブの列のすぐ後ろに入れる。 */
  const unsplitPane = (pane: number) => {
    const p = paneById(pane)
    const s = spaces().find((x) => x.panes.some((y) => y.id === pane))
    if (!p || !s || !isSplit(s)) return
    const k = winOf(s)
    apartPane(p, k, spacesIn(k).indexOf(s) + 1)
  }
  /** ペインのタブをすべて閉じる。 */
  const closePane = (pane: number) => {
    // 閉じたタブを外した並びを、次のタブを閉じる前に反映させる
    for (const id of paneById(pane)?.tabs ?? []) {
      closeTab(id)
      flush()
    }
  }
  /** ペインを、target のペインの side の側に動かす。whole なら target のワークスペースの全体の側。 */
  const dockPane = (p: Pane, target: number, side: PaneDir, whole = false) => {
    const t = pool.get(p.active)
    if (!t) return
    setSpaces(keepMain(paneBeside(spaces(), p, target, side, nextPane(), whole)))
    setCurrentTab(t)
  }
  /** ペインのタブを、新しい別のウィンドウに出す。 */
  const paneWindow = (p: Pane, at: { x: number; y: number }) => {
    const t = pool.get(p.active)
    if (!t) return
    popWith(
      at,
      (k) => {
        const { rest, own } = liftPane(p, k)
        return [...rest, own]
      },
      t,
    )
  }
  let marked: TabSlots | undefined
  /** id のタブを運んでいるあいだの、落とす先の印。whole ならワークスペースごと、pane があればそのペインごと運んでいる。 */
  const hintDrag = (id: number, x: number, y: number, whole: boolean, pane?: number) => {
    const slot = slotAt(x, y)
    if (marked !== slot?.slots) marked?.mark(undefined)
    marked = slot?.slots
    marked?.mark(slot?.at)
    const at = slot ? undefined : dockAt(id, x, y, whole, pane)
    setPaneHint(at && { space: at.space, rect: at.hint })
  }
  const clearHint = () => {
    marked?.mark(undefined)
    marked = undefined
    setPaneHint(undefined)
  }
  const dragAway = (id: number, at: { x: number; y: number } | undefined, whole = false) => {
    if (at) hintDrag(id, at.x, at.y, whole)
    else clearHint()
  }
  /**
   * タブの列から引き出した id のタブを、画面の上の位置で離したとき。タブの列、ペインの横、窓の外へ動かす。
   * 別のウィンドウのタブを本体の窓の page の中央で離したら、本体の窓に戻す。whole ならワークスペースごと動かす
   */
  const dropTab = (id: number, x: number, y: number, whole = false) => {
    clearHint()
    const slot = slotAt(x, y)
    const at = slot ? undefined : dockAt(id, x, y, whole)
    if (slot) apart(id, slot.win, slot.at, whole)
    else if (at?.side) dock(id, at.pane, at.side, at.whole)
    else if (at) back(id, whole)
    else if (outside(x, y)) openWindow(id, { x, y }, whole)
  }
  /** ペインをつまみで運んでいるあいだ。 */
  const dragPane = (pane: number, at: { x: number; y: number } | undefined) => {
    const p = paneById(pane)
    if (p && at) hintDrag(p.active, at.x, at.y, false, pane)
    else clearHint()
  }
  /** つまみで運んだペインを離したとき。タブの列、ほかのペインの横、窓の外へ、ペインのタブをすべて動かす。 */
  const dropPane = (pane: number, x: number, y: number) => {
    clearHint()
    const p = paneById(pane)
    if (!p) return
    const slot = slotAt(x, y)
    const at = slot ? undefined : dockAt(p.active, x, y, false, pane)
    if (slot) apartPane(p, slot.win, slot.at)
    else if (at?.side) dockPane(p, at.pane, at.side, at.whole)
    else if (at) apartPane(p, MAIN_WIN, spacesIn(MAIN_WIN).length)
    else if (outside(x, y)) paneWindow(p, { x, y })
  }
  const [paneMenu, setPaneMenu] = createSignal<{
    tab: Tab
    space: number
    pane: number
    x: number
    y: number
    moves: PaneMove[]
  }>()
  /** 分割したペインの何もないところを右クリックしたら、動かせる向きを出す。入力欄や画像などの上では出さない。 */
  const openPaneMenu = (t: Tab, e: MouseEvent) => {
    const s = spaceOf(t)
    const p = paneOf(t)
    const rects = s && rectsBySpace().get(s.id)
    if (e.defaultPrevented || !s || !p || !rects?.has(p.id)) return
    if (e.target instanceof Element && e.target.closest(NOT_EMPTY)) return
    if (hostOfTab(t).win.getSelection()?.toString()) return
    const moves = PANE_DIRS.flatMap((dir) => {
      const to = neighborOf(rects, p.id, dir)
      return to === undefined ? [] : [{ dir, to }]
    })
    if (!moves.length) return
    e.preventDefault()
    setCurrentTab(t)
    setPaneMenu({ tab: t, space: s.id, pane: p.id, x: e.clientX, y: e.clientY, moves })
  }
  /** open で新しいタブに開いたものを、操作中のペインの横に並べる。 */
  const openBeside = (side: SplitSide, open: () => void) => {
    const before = new Set(tabs())
    const from = currentTab()
    asNewTab(open)
    // 開いたタブを tabs() に反映させてから探す
    flush()
    const t = tabs().find((x) => !before.has(x))
    const p = paneOf(from)
    if (!t) return
    if (p) dock(t.id, p.id, side)
    else setCurrentTab(t)
  }
  const tabAction = (id: number, a: TabAction) => {
    const t = pool.get(id)
    const p = t && paneOf(t)
    if (a === 'window') openWindow(id)
    else if (p) dock(id, p.id, a)
  }
  /** 別のウィンドウにそれだけを出しているタブか。 */
  const aloneInWindow = (s: Space) => isAway(s) && tabsOf(s).length === 1 && spacesIn(winOf(s)).length === 1
  /** タブの右クリックで出す項目。ペインにほかのタブがあれば横に分けられる。 */
  const tabActions = (id: number): TabAction[] => {
    const t = pool.get(id)
    const s = t && spaceOf(t)
    if (!t || !s) return []
    if ((paneOf(t)?.tabs.length ?? 0) > 1) return ['right', 'down', 'window']
    return aloneInWindow(s) ? [] : ['window']
  }
  const tabEntry = (t: Tab): TabEntry => {
    const v = t.stack().at(-1) ?? { s: 'all' }
    return { id: t.id, label: labelOf(v), icon: iconOf(v) }
  }
  /**
   * k の窓で操作しているタブ。操作しているタブがほかの窓にあるときは、その窓に出しているワークスペースで最後に操作したもの。
   * 本体の窓に場所を出しているときは、その場所
   */
  const tabIn = (k: number) => {
    const place = k === MAIN_WIN ? mainPlace() : undefined
    if (place) return place
    const t = currentTab()
    const s = shownSpace(k)
    return spaceOf(t) === s ? t : faceTab(s)
  }
  /** タブが 1 つだけのワークスペースの、そのタブ。 */
  const loneTab = (id: number) => {
    const t = pool.get(id)
    const s = t && spaceOf(t)
    return s && tabsOf(s).length === 1 ? t : undefined
  }
  /**
   * k の窓のサイドバーに並べる、ワークスペースごとのタブ。分割したものは、ペインごとに出しているタブを 1 行に並べる。
   * タブが 1 つだけのものはペインに落とせる。2 つ以上あるものは、ほかの窓のタブの列か本体の窓の page の中央、または窓の外へ、ワークスペースごと動かす
   */
  const tabStrip = (k: number): TabStripProps => ({
    tabs: spacesIn(k).flatMap((s) => {
      const f = faceTab(s)
      if (!f || blankSpace(s)) return []
      const panes = isSplit(s)
        ? panesOf(s).flatMap((p) => {
            const t = pool.get(p.active)
            return t ? [tabEntry(t)] : []
          })
        : undefined
      return [{ ...tabEntry(f), count: tabsOf(s).length, panes, key: s.id }]
    }),
    current: tabIn(k)?.id ?? -1,
    onSelect: (id) => {
      const t = pool.get(id)
      if (t) setCurrentTab(t)
    },
    onClose: (id) => {
      const t = pool.get(id)
      const s = t && spaceOf(t)
      if (!s) return
      // 閉じたタブを外した並びを、次のタブを閉じる前に反映させる
      for (const x of tabsOf(s)) {
        closeTab(x)
        flush()
      }
    },
    onNew: () => onNew(addSpace),
    onAction: tabAction,
    actions: (e) => (loneTab(e.id) ? tabActions(e.id) : []),
    onMove: (id, before) => {
      const from = pool.get(id)
      const s = from && spaceOf(from)
      const b = before === undefined ? undefined : pool.get(before)
      if (s) moveSpace(s.id, b && spaceOf(b)?.id)
    },
    onDragAway: (id, at) => dragAway(id, at, !loneTab(id)),
    onDropAway: (id, x, y) => dropTab(id, x, y, !loneTab(id)),
    slots: slotsIn(k),
  })
  /** ペインの上端に出す、そのペインのタブ。 */
  const paneStrip = (p: Pane): TabStripProps => ({
    tabs: p.tabs.flatMap((id) => {
      const t = pool.get(id)
      return t ? [tabEntry(t)] : []
    }),
    current: p.active,
    onSelect: (id: number) => {
      const t = pool.get(id)
      if (t) setCurrentTab(t)
    },
    onClose: closeTab,
    onNew: () => onNew((views) => addInPane(p.id, views)),
    onAction: tabAction,
    actions: (e: TabEntry) => tabActions(e.id),
    onMove: (id, before) => setSpaces(movedInPane(spaces(), id, before)),
    onDragAway: dragAway,
    onDropAway: dropTab,
  })

  const firstTab = tabs()[0]
  const firstStack = firstTab?.stack()
  /**
   * 保存したタブを戻す。readView は保存した 1 段を読み、開けないものは undefined を返す。placeView は場所の名前の画面。
   * 起動時に開くものが前回の状態なら、前に出していたタブか場所を出す
   */
  const restoreTabs = (
    s: SavedTabs | undefined,
    readView: (v: unknown, from?: View) => View | undefined,
    placeView: (key: string) => View | undefined,
  ) => {
    const made = (Array.isArray(s?.tabs) ? s.tabs : [])
      .map((vs) =>
        (Array.isArray(vs) ? vs : []).reduce<View[]>((out, v) => {
          const read = readView(v, out.at(-1))
          return read ? [...out, read] : out
        }, []),
      )
      .map((vs) => (vs.length ? makeTab(vs) : undefined))
    const list = made.flatMap((t) => t ?? [])
    const at = typeof s?.current === 'number' ? s.current : 0
    const shown = made[at] ?? list[Math.min(Math.max(0, at), list.length - 1)]
    if (!shown) {
      // 前回の状態に戻すタブがなければ、空のタブの代わりに場所を出す
      const place = isBlank(currentTab()) && backPlace()
      if (place) setCurrentTab(place)
      return
    }
    const used = new Set<number>()
    const readSpace = (v: unknown): Space[] => {
      const x = recordOf(v)
      const panes = (Array.isArray(x.panes) ? x.panes : []).map((p): Pane => {
        const y = recordOf(p)
        const ids = (Array.isArray(y.tabs) ? y.tabs : []).flatMap((i) => {
          const t = typeof i === 'number' ? made[i] : undefined
          if (!t || used.has(t.id)) return []
          used.add(t.id)
          return [t.id]
        })
        const active = typeof y.active === 'number' ? made[y.active]?.id : undefined
        return {
          id: nextPane(),
          tabs: ids,
          active: active !== undefined && ids.includes(active) ? active : (ids[0] ?? -1),
        }
      })
      const tree = parseSplit(x.tree, (i) => (panes[i]?.tabs.length ? panes[i].id : undefined))
      const kept = tree ? leaves(tree) : []
      const ok = !!tree && new Set(kept).size === kept.length
      // 木に入らなかったペインのタブは、1 つずつのワークスペースにする
      for (const p of panes) if (!ok || !kept.includes(p.id)) for (const id of p.tabs) used.delete(id)
      return ok ? [{ id: nextSpace(), tree, panes: panes.filter((p) => kept.includes(p.id)) }] : []
    }
    const read = [
      ...(Array.isArray(s?.spaces) ? s.spaces : []).flatMap(readSpace),
      ...list.filter((t) => !used.has(t.id)).map(spaceFor),
    ]
    // 読み終える前にタブを操作していたら、そのタブは後ろに残して、表に出したままにする
    const cur = currentTab()
    const touched = tabs().length > 1 || (cur !== firstTab && !isPlace(cur)) || firstTab?.stack() !== firstStack
    if (touched) {
      setSpaces([...read, ...spaces()])
      return
    }
    const old = tabs()
    setSpaces(read)
    const key = prefs().start === 'last' && typeof s?.place === 'string' ? s.place : undefined
    const place = key && placeView(key)
    if (isPlace(cur) || (key && place)) {
      // 場所の下に出しておくワークスペース
      const under = read.find((x) => tabsOf(x).includes(shown.id))
      if (under) setShownIds((m) => new Map(m).set(MAIN_WIN, under.id))
      if (!isPlace(cur) && key && place) showPlace(key, place)
    } else setCurrentTab(shown)
    for (const t of old) pool.delete(t.id)
  }

  /** 書き出すタブ。savedView は画面の 1 段を書き出せる形にする。 */
  const savedTabs = (savedView: (v: View) => unknown): SavedTabs => {
    const list = tabs()
    const index = (id: number) => list.findIndex((t) => t.id === id)
    return {
      tabs: list.map((t) => t.stack().map(savedView)),
      current: list.indexOf(currentTab()),
      place: placeKey(),
      spaces: spaces().map((x) => ({
        tree: savedSplit(x.tree, (id) => x.panes.findIndex((p) => p.id === id)),
        panes: x.panes.map((p) => ({ tabs: p.tabs.map(index), active: index(p.active) })),
      })),
    }
  }

  const hintIn = (s: Space | undefined) => {
    const h = paneHint()
    return s && h?.space === s.id ? h.rect : undefined
  }
  /** 窓の面に、タブの画面と一緒に重ねるもの。本体の窓に場所を出しているあいだは、ペインの境目を出さない。 */
  const paneLayers = (s: () => Space | undefined) => (
    <>
      <Show when={hintIn(s())}>{(r) => <PaneHint rect={r()} />}</Show>
      <Show when={!(mainPlace() && winOf(s()) === MAIN_WIN) && splitSpace(s())}>
        {(sp) => (
          <Seams node={sp().tree} onSizes={(path, sizes) => setSpaces(resizedIn(spaces(), sp().id, path, sizes))} />
        )}
      </Show>
    </>
  )
  return {
    tabs,
    currentTab,
    setCurrentTab,
    spaces,
    setSpaces,
    spaceOf,
    paneOf,
    winOf,
    shownSpace,
    mainSpace,
    rectOfPane,
    stack,
    setStack,
    eachStack,
    openTab,
    openNewWindow,
    dropPopped,
    hostOfTab,
    stageOfTab,
    setPaneHint,
    hintOfPane,
    dragAway,
    dropTab,
    dragPane,
    dropPane,
    unsplitPane,
    closePane,
    placeTabs,
    isPlace,
    mainPlace,
    placeKey,
    showPlace,
    paneMenu,
    setPaneMenu,
    openPaneMenu,
    openBeside,
    tabIn,
    tabStrip,
    paneStrip,
    popped,
    popStages,
    setPopStages,
    setMainStage,
    restoreTabs,
    savedTabs,
    paneLayers,
  }
}
