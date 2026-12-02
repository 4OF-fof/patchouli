import type { Window as TauriWindow } from '@tauri-apps/api/window'
import { Show, createEffect, createMemo, createSignal } from 'solid-js'
import type { SavedPin, SavedTabs } from '../backend'
import { type Host, type IconRef, MAIN_HOST, type ToastLevel, hostOf, isElement } from '@patchouli/ui'
import {
  type DockAt,
  type Pane,
  type PaneDir,
  type PaneMove,
  type Rect,
  type Space,
  type SplitNode,
  type SplitSide,
  type TabAction,
  type TabEntry,
  type TabSlots,
  type TabStripProps,
  PaneHint,
  Seams,
  activated,
  besideAll,
  besidePane,
  dockOn,
  intoPane,
  isSplit,
  leaves,
  movedInPane,
  neighborOf,
  nextPopout,
  paneBeside,
  panesOf,
  paneWith,
  parseSplit,
  rectsOf,
  resizedIn,
  savedSplit,
  soleSpace,
  spread,
  tabsOf,
  viewportOf,
  within,
  withoutTab,
} from '@patchouli/frame'
import type { Into } from '../shell/tabs/newTab'
import { prefs } from '../model/prefs'
import { type Tab, type View, recordOf, sameView } from './view'

const PANE_DIRS: PaneDir[] = ['left', 'right', 'up', 'down']
const ALL: Rect = { x: 0, y: 0, w: 1, h: 1 }
const BLANK: View = { s: 'blank' }
/** 新しいタブの空の段は、ほかの画面を開いたら外す。 */
const opened = (vs: View[]) => (vs.length > 1 && vs[0]?.s === 'blank' ? vs.slice(1) : vs)
// 書き換えても変わらないタブはそのままにする。タブを戻す前に書き換えても、操作されたと見なさないように
const sameViews = (a: View[], b: View[]) => a.length === b.length && a.every((v, i) => v === b[i])
/** 行き先とピンの中で進んだ段を戻して、最初の画面を出す。戻した段は進む先に残す。 */
const rewind = (t: Tab) => t.setStack(t.stack().slice(0, 1))
/** 本体の窓のタブがなくなったときに置いておく、空のタブ。画面には出さない。 */
const isBlank = (t: Tab | undefined) => !!t && t.stack().length === 1 && t.stack()[0]?.s === 'blank'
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
  /** 起動したときに出す行き先。key は行き先の名前。 */
  start?: { key: string; view: View }
  /** 本体の窓のタブがなくなり、それまでに出した行き先もないときに出す行き先。 */
  home: () => { key: string; view: View } | undefined
  /** 新しいタブを開くとき。選んだ画面を into で新しいタブに開く。 */
  onNew: (into: Into) => void
  labelOf: (v: View) => string
  iconOf: (v: View) => IconRef
  notify: (message: string, level: ToastLevel) => void
  /** タブを閉じたとき。 */
  onTabGone: (id: number) => void
  /** 今も開ける画面か。開けなければ undefined、中身を合わせるなら直した画面を返す。開けなくなった画面はタブ・行き先・ピンから外す */
  keep: (v: View) => View | undefined
}

/** ピンの行き先の名前に付ける印。 */
export const PIN_KEY = 'pin:'

/** サイドバーのピン。ピン留めした時点のタブを、行き先として出す。 */
export interface Pin {
  id: string
  /** 名前を変えたときの名前。なければ画面の名前を出す。 */
  name?: string
  /** 出すワークスペース。ペインは 1 つずつタブを持つ。境目の幅を変えると、ここだけが変わる。 */
  space: Space
  /** ピン留めした時点の分割。書き出すのはこちら。 */
  tree: SplitNode
}

/** タブの、外からは触らせない段の書き換え。 */
interface TabParts {
  /** 進む先を捨てて、段を s にする。 */
  reset: (s: View[]) => void
  /** 段と進む先を、戻ったとは見なさずにそのまま入れ替える。 */
  replace: (s: View[], ahead: View[]) => void
}

/** タブ・ペイン・ワークスペースと、タブを出す別のウィンドウ。 */
export function createWorkspace(d: WorkspaceDeps) {
  const { onNew, labelOf, iconOf, notify, onTabGone } = d
  let tabSeq = 0
  // タブは、ワークスペースのペインから id で引く
  const pool = new Map<number, Tab>()
  const parts = new WeakMap<Tab, TabParts>()
  const makeTab = (views: View[] = [BLANK], from?: Tab, origin?: string): Tab => {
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
    const [sounds, setSounds] = createSignal<ReadonlySet<object>>(new Set())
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
      origin,
      playing: () => sounds().size > 0,
      sound: (source, on) =>
        setSounds((s) => {
          if (s.has(source) === on) return s
          const n = new Set(s)
          if (on) n.add(source)
          else n.delete(source)
          return n
        }),
    }
    parts.set(t, {
      reset: (s) => {
        setAhead([])
        setRawStack(opened(s))
      },
      replace: (s, rest) => {
        setAhead(rest)
        setRawStack(opened(s))
      },
    })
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
  const destByKey = new Map<string, Tab>()
  /** 行き先の画面。中で開いたものは、ふつうのタブと同じく行き先の段に積む。 */
  const destTab = (key: string, view: View) => {
    const t = makeTab([view])
    destByKey.set(key, t)
    return t
  }
  const firstDest = d.start && destTab(d.start.key, d.start.view)
  // サイドバーの行き先（アプリとピン）。タブの列には入れず、行き先ごとに画面を持って、本体の窓のワークスペースの代わりに出す。
  // ピンの行き先の名前は PIN_KEY にピンの ID を付けたもので、分割したピンはペインごとのタブがすべて同じ名前を持つ
  const [destOf, setDestOf] = createSignal<ReadonlyMap<number, string>>(
    new Map(firstDest && d.start ? [[firstDest.id, d.start.key]] : []),
  )
  const markDest = (list: Tab[], key?: string) =>
    setDestOf((m) => {
      const n = new Map(m)
      for (const t of list) {
        if (key) n.set(t.id, key)
        else n.delete(t.id)
      }
      return n
    })
  const isDest = (t: Tab | undefined) => !!t && destOf().has(t.id)
  /** t から開くタブが引き継ぐ、開いた元の行き先の名前。行き先のタブなら、その行き先。ピンは行き先として引き継がない。 */
  const originFrom = (t: Tab) => {
    const key = destOf().get(t.id)
    return key !== undefined && destByKey.get(key) === t ? key : t.origin
  }
  const newDest = (key: string, view: View) => {
    const t = destTab(key, view)
    markDest([t], key)
    return t
  }
  const [destTabs, setDestTabs] = createSignal<Tab[]>(firstDest ? [firstDest] : [])
  /** 本体の窓に出している行き先。 */
  const [mainDest, setMainDest] = createSignal(firstDest)
  /** 最後に出した行き先。本体の窓のタブがなくなったら、ここに戻る。 */
  const [lastDest, setLastDest] = createSignal(firstDest)
  const destKey = () => {
    const t = mainDest()
    return t && destOf().get(t.id)
  }
  /** 本体の窓に出している行き先の画面か。分割したピンは、ペインごとのタブをすべて出す。 */
  const shownDest = (t: Tab) => isDest(t) && destOf().get(t.id) === destKey()
  // いま操作しているタブ。別のウィンドウにあるタブのこともある
  const [currentTab, setCurrentTab] = createSignal(firstDest ?? startTab)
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
      if (isDest(t)) {
        setMainDest(t)
        setLastDest(t)
      } else if (!isAway(spaceOf(t))) setMainDest(undefined)
    },
  )
  const makeDest = (key: string, view: View) => {
    const t = newDest(key, view)
    setDestTabs((l) => [...l, t])
    return t
  }
  /**
   * 行き先を出す。初めてなら view で作る。fresh なら、すでにある行き先も view で作り直す。
   * again なら、本体の窓に出している行き先を最初の画面に戻す
   */
  const showDest = (key: string, view: View, fresh = false, again = false) => {
    const t = destByKey.get(key)
    if (t && fresh) parts.get(t)?.reset([view])
    else if (t && again && destKey() === key) rewind(t)
    setCurrentTab(t ?? makeDest(key, view))
  }
  /** 本体の窓のタブがなくなったときに戻る行き先。 */
  const backDest = () => lastDest() ?? homeDest()
  const homeDest = () => {
    const h = d.home()
    return h && (destByKey.get(h.key) ?? makeDest(h.key, h.view))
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
  /** 画面の外（検索・コマンドなど）から v を開く。ふつうのタブでは段に積み、行き先とピンでは新しいタブにして本体の窓の列の末尾に出す。 */
  const openOutside = (v: View) => {
    const cur = currentTab()
    if (!isDest(cur)) {
      cur.setStack([...cur.stack(), v])
      return
    }
    const t = makeTab([v], undefined, originFrom(cur))
    setSpaces([...spaces(), spaceFor(t)])
    setCurrentTab(t)
  }
  /**
   * list に本体の窓に出すワークスペースがなければ、空のタブを 1 つ作って足す。newWin は、いま開いた別のウィンドウ。
   * 空のタブは画面に出さず、本体の窓には最後に出した行き先を出す
   */
  const keepMain = (list: Space[], newWin?: number) => {
    const main = list.filter((s) => !isAway(s) && !(newWin !== undefined && s.win === newWin))
    coverMain(main)
    return main.length ? list : [...list, spaceFor(makeTab())]
  }
  // 新しいタブは、分割したワークスペースなら操作しているペインの裏に、分割していないものならタブの列のすぐ後ろに開く。
  // 同じタブから続けて開いたものは、開いた順に並べる。別のウィンドウにはタブの列がないので、本体の窓の末尾に開く。
  // 行き先から開いたものは、行き先の段を外して本体の窓の末尾に開く
  /** 操作中のタブから開く、views を開いた新しいタブ。行き先から開いたものは、行き先の段を外す。 */
  const tabFrom = (views: View[]) => {
    const cur = currentTab()
    const base = isDest(cur) ? cur.stack()[0] : undefined
    return makeTab(base && views.length > 1 && sameView(views[0], base) ? views.slice(1) : views, cur, originFrom(cur))
  }
  const openTab = (views: View[]): Tab => {
    const cur = currentTab()
    const t = tabFrom(views)
    const s = spaceOf(cur)
    const p = paneOf(cur)
    if (!s || !p || (isAway(s) && !isSplit(s))) {
      setSpaces([...spaces(), spaceFor(t)])
      return t
    }
    if (!isSplit(s)) {
      const list = spaces()
      let at = list.indexOf(s) + 1
      while (list[at] && !isSplit(list[at]) && pool.get(tabsOf(list[at])[0] ?? -1)?.from === cur) at++
      setSpaces(list.toSpliced(at, 0, spaceFor(t)))
      return t
    }
    let after = cur.id
    for (const id of p.tabs.slice(p.tabs.indexOf(cur.id) + 1)) {
      if (pool.get(id)?.from !== cur) break
      after = id
    }
    setSpaces(intoPane(spaces(), p.id, t.id, after, false))
    return t
  }
  /** 空のタブだけを置いたワークスペース。タブの列には並べない。 */
  const blankSpace = (s: Space) => !isSplit(s) && tabsOf(s).length === 1 && isBlank(pool.get(tabsOf(s)[0] ?? -1))
  const realSpace = (s: Space) => !blankSpace(s)
  /** 本体の窓のワークスペース main が空のタブだけなら、最後に出した行き先を出す。 */
  const coverMain = (main: Space[]) => {
    if (!mainDest() && main.every(blankSpace)) setMainDest(backDest())
  }
  /** 本体の窓で次に出すもの。出している行き先、出しているワークスペースのタブ、最後に出した行き先の順に探し、空のタブは出さない。 */
  const mainNext = (here: Space[]) => {
    const real = here.filter(realSpace)
    return (
      mainDest() ??
      faceTab(real.find((x) => x.id === shownIds().get(MAIN_WIN)) ?? real[0]) ??
      backDest() ??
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
  /** ids のタブをまとめて閉じる。操作していたタブを閉じたら、閉じたあとの並びから次に操作するタブを選ぶ。 */
  const closeTabs = (ids: Iterable<number>) => {
    const gone = [...new Set(ids)].flatMap((id) => {
      const t = pool.get(id)
      const s = t && spaceOf(t)
      return t && s ? [{ t, s }] : []
    })
    if (!gone.length) return
    let next = spaces()
    for (const { t } of gone) {
      onTabGone(t.id)
      next = withoutTab(next, t.id)
    }
    const here = next.filter((x) => !isAway(x))
    if (!here.length) {
      const own = spaceFor(makeTab())
      next = [...next, own]
      here.push(own)
    }
    // 次に操作するのは、同じペインで次に出すタブ。ペインがなくなったら同じワークスペースのもの、
    // それもなければ同じ窓の近くのワークスペースのもの。窓が空になったら、本体の窓のもの
    const cur = gone.find((g) => g.t === currentTab())
    let after: Tab | undefined
    if (cur) {
      const { t, s } = cur
      const pane = paneWith(s, t.id)?.id
      const k = winOf(s)
      const at = spacesIn(k).filter(realSpace).indexOf(s)
      const left = next.find((x) => x.id === s.id)
      const near = next.filter((x) => winOf(x) === k && realSpace(x))
      after =
        pool.get(left?.panes.find((p) => p.id === pane)?.active ?? -1) ??
        faceTab(left) ??
        faceTab(near[Math.min(at, near.length - 1)]) ??
        mainNext(here)
    }
    setSpaces(next)
    if (after) setCurrentTab(after)
    else coverMain(here)
    for (const { t } of gone) pool.delete(t.id)
  }
  const closeTab = (id: number) => closeTabs([id])
  /** t を閉じて、開いた元の行き先を出す。view は行き先を初めて出すときの画面。 */
  const backToDest = (t: Tab, view: View) => {
    const key = t.origin
    if (key === undefined) return
    // 閉じると次のタブを操作するタブにするので、行き先はそのあとに出す
    closeTab(t.id)
    showDest(key, view)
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
    return (w && hostOf(w)) || MAIN_HOST
  }
  const stageOfTab = (t: Tab) => {
    const s = spaceOf(t)
    if (!s) return isDest(t) ? mainStage() : undefined
    return isAway(s) ? popStages().get(winOf(s)) : mainStage()
  }
  // ペインを動かすときやタブを落とすときに、落とす先に重ねる印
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
   * 本体の窓に行き先を出しているあいだは、ペインの横には並べず、全体を戻す先にする
   */
  const dockAt = (id: number, x: number, y: number, whole = false, pane?: number): DockAt | undefined => {
    const w = winAt(x, y)
    const st = w && stageIn(w[0])
    const s = w && shownSpace(w[0])
    const at = w && st && s ? dockOn(w[1], st, s, x, y) : undefined
    const t = pool.get(id)
    if (!w || !at || !t) return undefined
    const away = w[0] === MAIN_WIN && isAway(spaceOf(t))
    if (w[0] === MAIN_WIN && mainDest()) return away ? { space: at.space, pane: at.pane, hint: ALL } : undefined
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
  const closePane = (pane: number) => closeTabs(paneById(pane)?.tabs ?? [])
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
    const pinAt = pinSlotAt(x, y)
    markPin(pinAt)
    const slot = pinAt === undefined ? slotAt(x, y) : undefined
    markSlot(slot)
    const at = slot || pinAt !== undefined ? undefined : dockAt(id, x, y, whole, pane)
    setPaneHint(at && { space: at.space, rect: at.hint })
  }
  const markSlot = (slot: ReturnType<typeof slotAt>) => {
    if (marked !== slot?.slots) marked?.mark(undefined)
    marked = slot?.slots
    marked?.mark(slot?.at)
  }
  const clearHint = () => {
    marked?.mark(undefined)
    marked = undefined
    markPin(undefined)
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
    const pinAt = pinSlotAt(x, y)
    if (pinAt !== undefined) return pinTab(id, whole, pinAt)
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
    const pinAt = pinSlotAt(x, y)
    if (pinAt !== undefined) return pinPane(p, pinAt)
    const slot = slotAt(x, y)
    const at = slot ? undefined : dockAt(p.active, x, y, false, pane)
    if (slot) apartPane(p, slot.win, slot.at)
    else if (at?.side) dockPane(p, at.pane, at.side, at.whole)
    else if (at) apartPane(p, MAIN_WIN, spacesIn(MAIN_WIN).length)
    else if (outside(x, y)) paneWindow(p, { x, y })
  }

  // サイドバーのピン。並べた順に持つ。ピンのタブは行き先として出し、画面を持つのは初めて出したときから
  const [pins, setPins] = createSignal<Pin[]>([])
  const pinKey = (p: Pin) => PIN_KEY + p.id
  const pinById = (id: string) => pins().find((p) => p.id === id)
  /** t がピンのタブなら、そのピン。 */
  const pinOfTab = (t: Tab) => {
    const key = destOf().get(t.id)
    return key?.startsWith(PIN_KEY) ? pinById(key.slice(PIN_KEY.length)) : undefined
  }
  /** ピンのペインごとのタブ。左上のペインから順に並べる。 */
  const pinTabs = (p: Pin) => panesOf(p.space).flatMap((x) => pool.get(x.active) ?? [])
  /** ピンのペインごとの画面。 */
  const pinViews = (p: Pin) => pinTabs(p).map((t) => t.stack()[0] ?? BLANK)
  const pinPlaying = (p: Pin) => pinTabs(p).some((t) => t.playing())
  /** 画面を作ってあるタブを出す前に、行き先の画面の並びに入れる。 */
  const makePinPages = (list: Tab[]) => setDestTabs((l) => [...l, ...list.filter((t) => !l.includes(t))])
  /** t をピンのタブにする。出している画面だけを残し、それを留めた画面にする。ピンは開いた元の行き先を持たない。 */
  const fixTab = (t: Tab) => {
    parts.get(t)?.reset([t.stack().at(-1) ?? BLANK])
    t.origin = undefined
  }
  /**
   * list のタブを行き先から外す。本体の窓に出していたら、stay があればそれに、なければ本体の窓のワークスペースか前の行き先に移る。
   * 読み直すまで値は変わらないので、外す前の値から次に出すものを決める
   */
  const leaveDest = (list: Tab[], stay?: Tab) => {
    const gone = new Set(list)
    markDest(list)
    setDestTabs((l) => l.filter((t) => !gone.has(t)))
    const last = lastDest()
    const keep = last && !gone.has(last) ? last : undefined
    if (last && !keep) setLastDest(stay)
    const main = mainDest()
    if (!main || !gone.has(main)) return
    const real = spacesIn(MAIN_WIN).filter(realSpace)
    const dest = stay ?? (real.length ? undefined : (keep ?? homeDest()))
    setMainDest(dest)
    if (!gone.has(currentTab())) return
    const next = dest ?? faceTab(real.find((x) => x.id === shownIds().get(MAIN_WIN)) ?? real[0])
    if (next) setCurrentTab(next)
  }
  /** space のタブをピンのタブにして、at 番目にピンを入れる。made なら、タブの画面はすでにあるので、そのまま行き先の画面にする。 */
  const addPin = (space: Space, at: number, made = false) => {
    const pin: Pin = { id: crypto.randomUUID(), space, tree: space.tree }
    const list = pinTabs(pin)
    for (const t of list) fixTab(t)
    markDest(list, pinKey(pin))
    if (made) makePinPages(list)
    setPins((l) => l.toSpliced(at, 0, pin))
    return pin
  }
  /** ピンにしたタブを、そのまま本体の窓に出す。操作していたタブなら操作するタブは変わらないので、出す行き先も書く。 */
  const showNow = (t: Tab) => {
    setCurrentTab(t)
    setMainDest(t)
    setLastDest(t)
  }
  const onePane = (t: Tab): Pane => ({ id: nextPane(), tabs: [t.id], active: t.id })
  const pinSpace = (t: Tab) => soleSpace(nextSpace(), nextPane(), [t.id])
  /** ids の裏のタブを、win の窓の独立したタブにする。 */
  const loose = (ids: number[], win: number | undefined) =>
    ids.flatMap((id) => {
      const t = pool.get(id)
      return t ? [spaceFor(t, win ?? MAIN_WIN)] : []
    })
  /**
   * id のタブを、ピンの欄の at 番目にピン留めして、タブの列から外す。whole なら分割したワークスペースごとピン留めし、
   * ペインの裏のタブは、ワークスペースのあった所に独立したタブとして残す。出していたタブなら、ピンを出す
   */
  const pinTab = (id: number, whole: boolean, at: number) => {
    const t = pool.get(id)
    const s = t && spaceOf(t)
    if (!t || !s) return
    const cur = currentTab()
    const shown = spaceOf(cur) === s
    if (whole && isSplit(s)) {
      const panes = panesOf(s)
      const behind = loose(
        panes.flatMap((p) => p.tabs.filter((x) => x !== p.active)),
        s.win,
      )
      const list = spaces()
      addPin(
        { id: nextSpace(), tree: s.tree, panes: panes.map((p) => ({ id: p.id, tabs: [p.active], active: p.active })) },
        at,
        true,
      )
      setSpaces(keepMain(list.toSpliced(list.indexOf(s), 1, ...behind)))
      if (shown) showNow(cur)
      return
    }
    addPin(pinSpace(t), at, true)
    setSpaces(keepMain(withoutTab(spaces(), id)))
    if (cur === t) showNow(t)
  }
  /** ペインで出しているタブをピンの欄の at 番目にピン留めして、ペインをワークスペースから外す。裏のタブは独立したタブとして残す。 */
  const pinPane = (p: Pane, at: number) => {
    const t = pool.get(p.active)
    const s = spaces().find((x) => x.panes.some((y) => y.id === p.id))
    if (!t || !s) return
    const rest = p.tabs.reduce(withoutTab, spaces())
    const i = rest.findIndex((x) => x.id === s.id)
    const after = i < 0 ? Math.min(spaces().indexOf(s), rest.length) : i + 1
    const behind = loose(
      p.tabs.filter((x) => x !== p.active),
      s.win,
    )
    addPin(pinSpace(t), at, true)
    setSpaces(keepMain(rest.toSpliced(after, 0, ...behind)))
    if (currentTab() === t) showNow(t)
  }
  /** ピンを外して、タブとして k の窓のタブの列の at 番目に入れ、そのタブを出す。 */
  const unpinTo = (id: string, k: number, at: number) => {
    const p = pinById(id)
    if (!p) return
    const list = pinTabs(p)
    const face = faceTab(p.space)
    leaveDest(list)
    setPins((l) => l.filter((x) => x.id !== id))
    putIn(spaces(), { ...p.space, win: k === MAIN_WIN ? undefined : k }, k, spacesIn(k)[at])
    if (face) setCurrentTab(face)
  }
  /** ピンの写しのワークスペース。ピンはそのまま残す。 */
  const copyOfPin = (p: Pin): Space => {
    const olds = panesOf(p.space)
    const panes = olds.map((x) => onePane(makeTab([pool.get(x.active)?.stack()[0] ?? BLANK])))
    const tree = parseSplit(
      savedSplit(p.space.tree, (pane) => olds.findIndex((o) => o.id === pane)),
      (i) => panes[i]?.id,
    ) ?? { pane: panes[0]?.id ?? -1 }
    return { id: nextSpace(), tree, panes }
  }
  /** ピンの写しを、本体の窓のタブの列の末尾に新しいタブとして開いて出す。 */
  const openPinTab = (id: string) => {
    const p = pinById(id)
    if (!p) return
    const s = copyOfPin(p)
    setSpaces(keepMain([...spaces(), s]))
    const t = pool.get(s.panes[0]?.active ?? -1)
    if (t) setCurrentTab(t)
  }
  /** ピンの写しを、新しい別のウィンドウに出す。 */
  const openPinWindow = (id: string, at?: { x: number; y: number }) => {
    const p = pinById(id)
    if (!p) return
    const s = copyOfPin(p)
    const t = pool.get(s.panes[0]?.active ?? -1)
    if (t) popWith(at, (k) => [...spaces(), { ...s, win: k }], t)
  }
  /** ピンのタブを閉じる。 */
  const dropPinTabs = (list: Tab[], stay?: Tab) => {
    leaveDest(list, stay)
    for (const t of list) {
      onTabGone(t.id)
      pool.delete(t.id)
    }
  }
  const removePin = (id: string) => {
    const p = pinById(id)
    if (!p) return
    setPins((l) => l.filter((x) => x.id !== id))
    dropPinTabs(pinTabs(p))
  }
  /** id のピンを before の前に動かす。before がなければ末尾。 */
  const movePin = (id: string, before: string | undefined) => {
    const p = pinById(id)
    if (!p) return
    const rest = pins().filter((x) => x !== p)
    const at = before === undefined ? rest.length : rest.findIndex((x) => x.id === before)
    if (at >= 0) setPins(rest.toSpliced(at, 0, p))
  }
  /** ピンの名前を変える。空なら画面の名前に戻す。 */
  const renamePin = (id: string, name: string) =>
    setPins((l) => l.map((p) => (p.id === id ? { ...p, name: name.trim() || undefined } : p)))
  /** v の画面のピンを、ピンの欄の末尾に足す。 */
  const addPinView = (v: View) => addPin(pinSpace(makeTab([v])), pins().length)
  /** ピンを本体の窓に出す。分割したものは、最後に操作したペインを操作する。 */
  const showPinOf = (p: Pin) => {
    makePinPages(pinTabs(p))
    const t = faceTab(p.space)
    if (t) setCurrentTab(t)
  }
  /** again なら、本体の窓に出しているピンを留めた画面に戻す。 */
  const showPin = (id: string, again = false) => {
    const p = pinById(id)
    if (!p) return
    if (again && destKey() === pinKey(p)) for (const t of pinTabs(p)) rewind(t)
    showPinOf(p)
  }
  /** 本体の窓に出している、分割したピン。 */
  const splitPin = () => {
    const t = mainDest()
    const p = t && pinOfTab(t)
    return p && isSplit(p.space) ? p : undefined
  }
  /** 分割したピンの境目の幅を変える。書き出す分割は変えない。 */
  const resizePin = (id: string, path: number[], sizes: number[]) =>
    setPins((l) =>
      l.map((p) => (p.id === id ? { ...p, space: resizedIn([p.space], p.space.id, path, sizes)[0] ?? p.space } : p)),
    )
  const everyTab = () => new Set([...tabs(), ...destTabs(), ...pins().flatMap(pinTabs)])
  /** タブ・行き先・ピンの段と進む先を、名前の変更などに合わせて f で書き換える。 */
  const eachView = (f: (v: View) => View) => {
    for (const t of everyTab()) {
      const s = t.stack().map(f)
      const ahead = t.ahead().map(f)
      if (!sameViews(s, t.stack()) || !sameViews(ahead, t.ahead())) parts.get(t)?.replace(s, ahead)
    }
  }
  /**
   * 開けなくなった画面を、タブ・行き先・ピンの段と進む先から外す。何も残らないタブは閉じる。
   * 行き先とピンは最初の画面を残す。最初の画面が開けなくなったピンはそのペインを外し、ペインがなくなったピンは外す。
   * 出している分割したピンのペインが外れたら、残ったペインを出す
   */
  createEffect(
    () => {
      const pinned = new Set(pins().flatMap(pinTabs))
      const dead: Tab[] = []
      const fix: { t: Tab; views: View[]; ahead: View[] }[] = []
      for (const t of everyTab()) {
        const s = t.stack()
        const kept = s.map((v) => d.keep(v))
        if (pinned.has(t) && s.length && !kept[0]) {
          dead.push(t)
          continue
        }
        const head = isDest(t) || pinned.has(t)
        const views = s.flatMap((v, i) => kept[i] ?? (i === 0 && head ? [v] : []))
        const ahead = t.ahead().flatMap((v) => d.keep(v) ?? [])
        if (!sameViews(views, s) || !sameViews(ahead, t.ahead())) fix.push({ t, views, ahead })
      }
      return { dead, fix }
    },
    ({ dead, fix }) => {
      for (const x of fix) if (x.views.length) parts.get(x.t)?.replace(x.views, x.ahead)
      closeTabs(fix.flatMap((x) => (x.views.length ? [] : [x.t.id])))
      if (!dead.length) return
      const ids = dead.map((t) => t.id)
      const main = mainDest()
      let stay: Tab | undefined
      const next = pins().flatMap((p) => {
        if (!pinTabs(p).some((t) => ids.includes(t.id))) return [p]
        const space = ids.reduce(withoutTab, [p.space])[0]
        const tree = ids.reduce(withoutTab, [{ ...p.space, tree: p.tree }])[0]?.tree
        if (!space || !tree) return []
        if (main && ids.includes(main.id) && pinTabs(p).includes(main)) stay = faceTab(space)
        return [{ ...p, space, tree }]
      })
      setPins(next)
      dropPinTabs(dead, stay)
    },
  )
  // ピンの欄。本体の窓のサイドバーにだけある
  let pinSlots: TabSlots | undefined
  let pinMarked = false
  const setPinSlots = (s: TabSlots | undefined) => {
    pinSlots = s
  }
  /** 画面の上の位置がピンの欄の上なら、そこで離したときに入る番号。 */
  const pinSlotAt = (x: number, y: number) => {
    const w = winAt(x, y)
    if (!w || w[0] !== MAIN_WIN || !pinSlots) return undefined
    const v = viewportOf(w[1])
    return pinSlots.slotAt(x - v.x, y - v.y)
  }
  const markPin = (i: number | undefined) => {
    if (i !== undefined || pinMarked) pinSlots?.mark(i)
    pinMarked = i !== undefined
  }
  /** ピンを欄の外へ運んでいるあいだ。タブの列の上なら、入る所に印を出す。 */
  const dragPin = (_id: string, at: { x: number; y: number } | undefined) => {
    if (!at) return clearHint()
    markSlot(pinSlotAt(at.x, at.y) === undefined ? slotAt(at.x, at.y) : undefined)
  }
  /** ピンを欄の外で離したとき。タブの列なら外してタブにし、窓の外ならピンは残して別のウィンドウに出す。 */
  const dropPin = (id: string, x: number, y: number) => {
    clearHint()
    if (pinSlotAt(x, y) !== undefined) return
    const slot = slotAt(x, y)
    if (slot) unpinTo(id, slot.win, slot.at)
    else if (outside(x, y)) openPinWindow(id, { x, y })
  }
  /** タブの画面を置く位置。分割したピンのタブは、ピンの分割の中の位置。 */
  const rectOf = (t: Tab) => {
    const p = pinOfTab(t)
    if (p) return isSplit(p.space) ? rectsOf(p.space.tree).get(paneWith(p.space, t.id)?.id ?? -1) : undefined
    const s = spaceOf(t)
    return rectOfPane(s, s && paneWith(s, t.id)?.id)
  }
  /** 同じワークスペースか、同じ行き先のタブか。 */
  const together = (a: Tab, b: Tab) =>
    isDest(a) || isDest(b) ? destOf().get(a.id) === destOf().get(b.id) : spaceOf(a) === spaceOf(b)
  /** 書き出すピン。 */
  const savedPins = (savedView: (v: View) => unknown): SavedPin[] =>
    pins().map((p) => {
      const panes = panesOf(p.space)
      const index = (pane: number) => panes.findIndex((x) => x.id === pane)
      return {
        id: p.id,
        ...(p.name && { name: p.name }),
        tabs: panes.map((x) => savedView(pool.get(x.active)?.stack()[0] ?? BLANK)),
        ...(!('pane' in p.tree) && { tree: savedSplit(p.tree, index) }),
      }
    })
  /** 保存したピンを読む。readView は保存した 1 段を読み、開けないものは undefined を返す。 */
  const readPins = (list: unknown, readView: (v: unknown) => View | undefined) => {
    const ids = new Set<string>()
    const read = (Array.isArray(list) ? list : []).flatMap((x): Pin[] => {
      const r = recordOf(x)
      const id = typeof r.id === 'string' && r.id && !ids.has(r.id) ? r.id : undefined
      if (!id) return []
      ids.add(id)
      const panes = (Array.isArray(r.tabs) ? r.tabs : []).map((v) => {
        const view = readView(v)
        return view && onePane(makeTab([view]))
      })
      const first = panes.find((p) => p !== undefined)
      const tree = parseSplit(r.tree, (i) => panes[i]?.id) ?? (first && { pane: first.id })
      const kept = tree ? leaves(tree) : []
      for (const p of panes) if (p && !kept.includes(p.id)) pool.delete(p.active)
      if (!tree) return []
      const used = panes.flatMap((p) => (p && kept.includes(p.id) ? [p] : []))
      const name = typeof r.name === 'string' && r.name ? r.name : undefined
      const pin: Pin = { id, ...(name && { name }), space: { id: nextSpace(), tree, panes: used }, tree }
      const own = pinTabs(pin)
      for (const t of own) fixTab(t)
      markDest(own, pinKey(pin))
      return [pin]
    })
    setPins(read)
    return read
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
    if (isElement(e.target) && e.target.closest(NOT_EMPTY)) return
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
  /** views を開いた新しいタブを、操作中のペインの横に新しいペインを作って並べる。ペインがなければ新しいタブで開く。 */
  const openBeside = (side: SplitSide, views: View[]) => {
    const p = paneOf(currentTab())
    const t = p ? tabFrom(views) : openTab(views)
    if (p) setSpaces(keepMain(besidePane(spaces(), p.id, t.id, side, nextPane())))
    setCurrentTab(t)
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
  /** タブの列の項目。group のどれかで音が鳴っているあいだは、アイコンをスピーカーにする。 */
  const tabEntry = (t: Tab, group: readonly Tab[] = [t]): TabEntry => {
    const v = t.stack().at(-1) ?? { s: 'all' }
    return { id: t.id, label: labelOf(v), icon: group.some((x) => x.playing()) ? 'volume' : iconOf(v) }
  }
  const tabsIn = (ids: readonly number[]) => ids.flatMap((id) => pool.get(id) ?? [])
  /**
   * k の窓で操作しているタブ。操作しているタブがほかの窓にあるときは、その窓に出しているワークスペースで最後に操作したもの。
   * 本体の窓に行き先を出しているときは、その行き先
   */
  const tabIn = (k: number) => {
    const dest = k === MAIN_WIN ? mainDest() : undefined
    if (dest) return dest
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
            return t ? [tabEntry(t, tabsIn(p.tabs))] : []
          })
        : undefined
      return [{ ...tabEntry(f, tabsIn(tabsOf(s))), count: tabsOf(s).length, panes, key: s.id }]
    }),
    current: tabIn(k)?.id ?? -1,
    onSelect: (id) => {
      const t = pool.get(id)
      if (t) setCurrentTab(t)
    },
    onClose: (id) => {
      const t = pool.get(id)
      const s = t && spaceOf(t)
      if (s) closeTabs(tabsOf(s))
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
   * 保存したタブを戻す。readView は保存した 1 段を読み、開けないものは undefined を返す。destView は行き先の名前の画面。
   * 起動時に開くものが前回の状態なら、前に出していたタブか行き先を出す
   */
  const restoreTabs = (
    s: SavedTabs | undefined,
    readView: (v: unknown, from?: View) => View | undefined,
    destView: (key: string) => View | undefined,
  ) => {
    const pinsRead = readPins(s?.pins, (v) => readView(v))
    const pinFor = (key: unknown) => pinsRead.find((p) => pinKey(p) === key)
    const start = prefs().start
    // 起動時に開くピンがなくなっていたら、すべての項目を出す
    const startPin = start.startsWith(PIN_KEY) ? pinFor(start) : start === 'last' ? pinFor(s?.dest) : undefined
    const lost = start.startsWith(PIN_KEY) && !startPin
    const origins = Array.isArray(s?.origins) ? s.origins : []
    const originAt = (i: number) => {
      const key = origins[i]
      return typeof key === 'string' ? key : undefined
    }
    const made = (Array.isArray(s?.tabs) ? s.tabs : [])
      .map((vs) =>
        (Array.isArray(vs) ? vs : []).reduce<View[]>((out, v) => {
          const read = readView(v, out.at(-1))
          return read ? [...out, read] : out
        }, []),
      )
      .map((vs, i) => (vs.length ? makeTab(vs, undefined, originAt(i)) : undefined))
    const list = made.flatMap((t) => t ?? [])
    const at = typeof s?.current === 'number' ? s.current : 0
    const shown = made[at] ?? list[Math.min(Math.max(0, at), list.length - 1)]
    if (!shown) {
      // 前回の状態に戻すタブがなければ、空のタブの代わりに行き先を出す
      if (!isBlank(currentTab())) return
      if (startPin) return showPinOf(startPin)
      const dest = backDest()
      if (dest) setCurrentTab(dest)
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
    const touched = tabs().length > 1 || (cur !== firstTab && !isDest(cur)) || firstTab?.stack() !== firstStack
    if (touched) {
      setSpaces([...read, ...spaces()])
      return
    }
    const old = tabs()
    setSpaces(read)
    const key = start === 'last' && typeof s?.dest === 'string' && !s.dest.startsWith(PIN_KEY) ? s.dest : undefined
    const dest = key && destView(key)
    const home = lost ? homeDest() : undefined
    if (isDest(cur) || startPin || home || (key && dest)) {
      // 行き先の下に出しておくワークスペース
      const under = read.find((x) => tabsOf(x).includes(shown.id))
      if (under) setShownIds((m) => new Map(m).set(MAIN_WIN, under.id))
      if (startPin) showPinOf(startPin)
      else if (home) setCurrentTab(home)
      else if (!isDest(cur) && key && dest) showDest(key, dest)
    } else setCurrentTab(shown)
    for (const t of old) pool.delete(t.id)
  }

  /** 書き出すタブ。savedView は画面の 1 段を書き出せる形にする。 */
  const savedTabs = (savedView: (v: View) => unknown): SavedTabs => {
    const list = tabs()
    const index = (id: number) => list.findIndex((t) => t.id === id)
    return {
      tabs: list.map((t) => t.stack().map(savedView)),
      origins: list.map((t) => t.origin ?? null),
      current: list.indexOf(currentTab()),
      dest: destKey(),
      spaces: spaces().map((x) => ({
        tree: savedSplit(x.tree, (id) => x.panes.findIndex((p) => p.id === id)),
        panes: x.panes.map((p) => ({ tabs: p.tabs.map(index), active: index(p.active) })),
      })),
      pins: savedPins(savedView),
    }
  }

  const hintIn = (s: Space | undefined) => {
    const h = paneHint()
    return s && h?.space === s.id ? h.rect : undefined
  }
  /** 窓の面に、タブの画面と一緒に重ねるもの。本体の窓に行き先を出しているあいだは、ペインの境目を出さない。 */
  const paneLayers = (s: () => Space | undefined) => (
    <>
      <Show when={hintIn(s())}>{(r) => <PaneHint rect={r()} />}</Show>
      <Show when={!(mainDest() && winOf(s()) === MAIN_WIN) && splitSpace(s())}>
        {(sp) => (
          <Seams node={sp().tree} onSizes={(path, sizes) => setSpaces(resizedIn(spaces(), sp().id, path, sizes))} />
        )}
      </Show>
      <Show when={winOf(s()) === MAIN_WIN && splitPin()}>
        {(p) => <Seams node={p().space.tree} onSizes={(path, sizes) => resizePin(p().id, path, sizes)} />}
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
    openOutside,
    eachView,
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
    backToDest,
    destTabs,
    isDest,
    shownDest,
    mainDest,
    destKey,
    showDest,
    pins,
    pinOfTab,
    pinViews,
    pinPlaying,
    showPin,
    removePin,
    movePin,
    renamePin,
    addPinView,
    openPinTab,
    openPinWindow,
    dragPin,
    dropPin,
    setPinSlots,
    rectOf,
    together,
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
