import { type Accessor, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import type { Backend } from '../backend'
import type { Selection } from './selection'
import type { BandSibling } from '@patchouli/frame'
import { asNewTab, inNewTab } from '../shell/tabs/newTab'
import { isInside } from '../model/archive'
import { type Folder, extensionOf, isProjectLike } from '../model/folder'
import { type Item, type Library, samePlace } from '../model/library'
import { prefs, screenStart } from '../model/prefs'
import type { ScreenInfo } from '../plugins/types'
import { assetIndex } from '../pages/asset/position'
import { screenOfView } from '../pages/screen'
import { type AppScreen, type Tab, type View, sameView } from './view'

export interface NavigationDeps {
  backend: Backend
  lib: Accessor<Library>
  screens: Accessor<ScreenInfo[]>
  selection: Selection
  stack: () => View[]
  setStack: (s: View[]) => void
  eachStack: (f: (s: View[]) => View[]) => void
  openTab: (views: View[]) => void
  /** サイドバーの行き先を出す。key は行き先の名前、v は初めて出すときの画面。fresh なら、すでにある行き先も v で作り直す。 */
  showDest: (key: string, v: View, fresh?: boolean) => void
  persist: (job: () => Promise<void>) => void
  failLoad: (e: unknown) => void
}

const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

const FIXED_DESTS: Partial<Record<string, View>> = {
  all: { s: 'all' },
  collections: { s: 'clist' },
  tags: { s: 'tlist' },
  tidy: { s: 'tidy' },
}

/** 行き先の名前の画面。プラグインの行き先は、なくなっていたら undefined。 */
export function destViewOf(key: string, screens: ScreenInfo[]): View | undefined {
  const fixed = FIXED_DESTS[key]
  if (fixed) return fixed
  const screen = screens.find((s) => screenStart(s.plugin, s.id) === key)
  return screen && { s: 'screen', plugin: screen.plugin, id: screen.id }
}

const withoutItem = (vs: View[], id: string) =>
  vs.flatMap((v): View[] => {
    if (v.s === 'note') return v.id === id ? [] : [v]
    if (v.s === 'archive') return isInside(v.id, id) ? [] : [v]
    if (v.s === 'entry') return v.items.some((it) => isInside(it.archive, id)) ? [] : [v]
    if (v.s !== 'asset' || !v.list.includes(id)) return [v]
    const at = assetIndex(v)
    const list = v.list.filter((x) => x !== id)
    if (!list.length) return []
    const cur = v.list[at]
    return [{ ...v, list, index: cur === id ? Math.min(at, list.length - 1) : list.indexOf(cur ?? '') }]
  })

/** 設定とプラグインは、どこから開いても自身だけをパンくずに出す。プラグインと外部ツールの詳細は、プラグインの一覧の下に置く */
const ownRoute = (v: View): View[] | undefined => {
  if (v.s === 'settings' || v.s === 'plugins') return [v]
  if (v.s === 'plugin' || v.s === 'tool') return [{ s: 'plugins' }, v]
  return undefined
}

/** フォルダの画面。拡張フォルダは中の素材の一覧にする */
const folderView = (f: Folder): View => ({ s: 'folder', id: f.id, ...(extensionOf(f) && { list: true }) })

/** 画面を開く・戻る・横から覗く（Peek）と、最近開いたもの。 */
export function createNavigation(d: NavigationDeps) {
  const { backend, lib, screens, selection, stack, setStack, eachStack, openTab, showDest, persist, failLoad } = d
  const view = () => stack().at(-1) ?? { s: 'all' }

  const go = (v: View) => {
    // タブで開けない画面は、アプリと同じく 1 つだけ持つ画面を作り直して出す
    if (v.s === 'screen' && screenOfView(screens(), v)?.tab === false) {
      showDest(screenStart(v.plugin, v.id), v, true)
      return
    }
    const into = inNewTab()
    if (typeof into === 'function') into([v])
    else if (into) openTab([...stack(), v])
    else setStack([...stack(), v])
  }
  const itemView = (id: string, list?: string[], at?: number): View | undefined => {
    const it = lib().byId.get(id)
    if (!it) return undefined
    if (it.note) return { s: 'note', id }
    if (lib().formats.get(it.ext)?.archive) return { s: 'archive', id, name: it.name, path: '' }
    const l = (list ?? [id]).filter((x) => lib().byId.get(x)?.note === false)
    return { s: 'asset', list: l, index: Math.max(0, l.indexOf(id)), at }
  }
  const openFolder = (id: string) => go({ s: 'folder', id })
  const openItem = (id: string, list?: string[], at?: number) => {
    const v = itemView(id, list, at)
    if (v) go(v)
  }
  /** パンくずの段から切り替えられる、同じ種類の仲間。来た道によらず、その段の画面だけで決める */
  const siblingItems = (v: View): Item[] | undefined => {
    if (v.s === 'asset') {
      const list = v.list.flatMap((id) => lib().byId.get(id) ?? [])
      return list.length > 1 ? list : undefined
    }
    if (v.s === 'entry') return v.items.length > 1 ? v.items : undefined
    const n = v.s === 'note' ? lib().byId.get(v.id) : undefined
    return n && lib().items.filter((it) => samePlace(it, n))
  }
  const placeViews = (it: Item): View[] => (it.folder ? lib().folderPath(it.folder) : []).map(folderView)
  /** 書庫の中のフォルダを開いた画面と、その上の段 */
  const archiveViews = (id: string, path: string): View[] => {
    const it = lib().byId.get(id)
    // 取り出した書庫の id は「親の id!親の中の path」
    const cut = id.lastIndexOf('!')
    const inner = id.slice(cut + 1)
    const above = it ? placeViews(it) : cut > 0 ? archiveViews(id.slice(0, cut), dirOf(inner)) : []
    const name = it?.name ?? inner.slice(inner.lastIndexOf('/') + 1)
    const dirs = path.split('/').map((_, i, a) => a.slice(0, i + 1).join('/'))
    return [...above, ...['', ...(path ? dirs : [])].map((p): View => ({ s: 'archive', id, name, path: p }))]
  }
  const aboveOf = (v: View): View[] => {
    if (v.s === 'folder') return lib().folderPath(v.id).slice(0, -1).map(folderView)
    if (v.s === 'archive') return archiveViews(v.id, v.path).slice(0, -1)
    if (v.s === 'entry') {
      const it = v.items[assetIndex(v)]
      return it ? archiveViews(it.archive, dirOf(it.path)) : []
    }
    const id = v.s === 'note' ? v.id : v.s === 'asset' ? v.list[assetIndex(v)] : undefined
    const it = id ? lib().byId.get(id) : undefined
    return it ? placeViews(it) : []
  }
  /** パンくずの段。来た道によらず、タブで最初に開いた画面から、今の画面の所属をたどる */
  const routeOf = (views: View[]): View[] => {
    const cur = views.at(-1) ?? { s: 'all' }
    const own = ownRoute(cur)
    if (own) return own
    const start = views[0]
    if (!start || sameView(start, cur)) return [cur]
    const up = aboveOf(cur)
    return [start, ...up.slice(up.findIndex((v) => sameView(v, start)) + 1), cur]
  }
  const siblingsOf = (t: Tab, i: number): BandSibling[] | undefined => {
    const v = t.stack()[i]
    if (!v) return undefined
    const here =
      v.s === 'note'
        ? v.id
        : v.s === 'asset'
          ? v.list[assetIndex(v)]
          : v.s === 'entry'
            ? v.items[assetIndex(v)]?.id
            : undefined
    const folder = v.s === 'folder' && !v.path && !v.file ? lib().folderBy.get(v.id) : undefined
    const kin = !folder
      ? undefined
      : folder.type === null
        ? lib()
            .foldersIn({ folder: folder.parent })
            .filter((f) => f.type === null)
        : isProjectLike(folder) && (!extensionOf(folder) || (v.s === 'folder' && v.list))
          ? lib().projects
          : undefined
    const list: BandSibling[] | undefined = kin
      ? kin.map((f) => ({
          id: f.id,
          icon: f.type === null ? 'group' : 'project',
          label: f.name,
          current: f.id === folder?.id,
        }))
      : v.s === 'tag'
        ? [...lib().tagGroups().keys()]
            .toSorted((a, b) => a.localeCompare(b, 'ja'))
            .map((tag) => ({ id: tag, icon: 'hash', label: tag, current: v.tag === tag }))
        : siblingItems(v)?.map((it) => ({
            id: it.id,
            icon: it.note ? 'note' : 'file',
            label: it.name,
            current: it.id === here,
          }))
    return list?.toSorted((a, b) => Number(b.current) - Number(a.current))
  }
  const toSibling = (t: Tab, i: number, id: string) => {
    const v = t.stack()[i]
    if (!v) return
    const sibling = v.s === 'folder' ? lib().folderBy.get(id) : undefined
    const to: View | undefined = sibling
      ? folderView(sibling)
      : v.s === 'tag'
        ? { s: 'tag', tag: id }
        : v.s === 'entry'
          ? { ...v, index: v.items.findIndex((it) => it.id === id) }
          : itemView(
              id,
              siblingItems(v)?.map((it) => it.id),
            )
    if (to) t.setStack([...t.stack().slice(0, i), to])
  }
  const [peek, setPeekId] = createSignal<string>()
  /** 重ねて表示した素材の、右の情報欄を出すか */
  const [peekInfo, setPeekInfo] = createSignal(true)
  const setPeek = (id: string | undefined, o?: { info?: false }) => {
    setPeekInfo(o?.info ?? true)
    setPeekId(id)
    if (id) setPeekViewOnly(undefined)
  }
  const [peekUrl, setPeekUrl] = createSignal<string>()
  /** 重ねて表示した画面。ピンの中で別の画面に移ったときに出す */
  const [peekView, setPeekViewOnly] = createSignal<View>()
  const setPeekView = (v: View | undefined) => {
    if (v) {
      setPeekId(undefined)
      setPeekUrl(undefined)
    }
    setPeekViewOnly(v)
  }
  const peekItem = (id: string) => {
    setPeekUrl(undefined)
    setPeek(id)
  }
  const openRef = (id: string) => {
    const how = prefs().openLink
    if (inNewTab() || how === 'here') openItem(id)
    else if (how === 'tab') asNewTab(() => openItem(id))
    else if (lib().byId.has(id)) peekItem(id)
  }
  /** URL の埋め込み。素材のリンクと同じく、開き方の設定に合わせる。 */
  const openPage = (url: string) => {
    const how = prefs().openLink
    if (inNewTab() || how === 'here') go({ s: 'web', url })
    else if (how === 'tab') asNewTab(() => go({ s: 'web', url }))
    else {
      setPeek(undefined)
      setPeekViewOnly(undefined)
      setPeekUrl(url)
    }
  }

  createEffect(
    () => stack(),
    () => {
      setPeek(undefined)
      setPeekUrl(undefined)
      setPeekViewOnly(undefined)
      selection.clear()
    },
  )
  const OPENED = 20
  const [opened, setOpened] = createSignal<string[]>([])
  // 読み終える前に開いたものは、先頭に残す
  onSettled(
    () =>
      void backend
        .openHistory?.()
        .then((ids) => setOpened([...new Set([...opened(), ...ids])].slice(0, OPENED)), failLoad),
  )
  let saveOpened: ReturnType<typeof setTimeout> | undefined
  // 素材を送って見るたびに書かないよう、少し待ってから残す
  createEffect(
    () => {
      const v = stack().at(-1)
      return v?.s === 'note'
        ? v.id
        : v?.s === 'asset'
          ? v.list[assetIndex(v)]
          : v?.s === 'archive' && lib().byId.has(v.id)
            ? v.id
            : undefined
    },
    (id) => {
      const list = opened()
      if (!id || list[0] === id) return
      const next = [id, ...list.filter((x) => x !== id)].slice(0, OPENED)
      setOpened(next)
      clearTimeout(saveOpened)
      saveOpened = setTimeout(() => persist(async () => backend.saveOpenHistory?.(next)), 1000)
    },
  )
  onCleanup(() => clearTimeout(saveOpened))

  // 先に頼んだ保存が、ごみ箱に移動したあとでメタ情報を書き直さないよう、保存と同じ順番に並べる
  /** 消えた項目を、タブ・Peek・選択から外す。 */
  const forget = (ids: string[]) => {
    // 書いた並びは次の更新まで読めないので、すべての項目を 1 度に外す
    eachStack((s) =>
      ids.reduce((vs, id) => {
        const rest = withoutItem(vs, id)
        // 変わらないタブはそのままにする。タブを戻す前に呼ばれても、操作されたと見なさないように
        if (rest.length === vs.length && rest.every((v, i) => v === vs[i])) return vs
        return rest.length ? rest : [{ s: 'all' }]
      }, s),
    )
    const p = peek()
    if (p && ids.includes(p)) setPeek(undefined)
    const pv = peekView()
    if (pv && ids.reduce((vs, id) => withoutItem(vs, id), [pv])[0] !== pv) setPeekViewOnly(undefined)
    // 呼ぶ前にライブラリから消した項目は、まだ lib() に反映されていないことがある
    selection.set(selection.ids().filter((id) => !ids.includes(id) && lib().byId.has(id)))
  }

  const appScreens = (): AppScreen[] =>
    screens()
      .filter((s) => s.app)
      .map((s) => ({ key: screenStart(s.plugin, s.id), label: s.label, icon: s.icon }))

  const destView = (key: string) => destViewOf(key, screens())
  /** パンくずの先頭に出す、タブを開いた元の行き先の画面。設定とプラグインの画面と、なくなった行き先では出さない。 */
  const originOf = (views: View[], key: string | undefined) =>
    key === undefined || ownRoute(views.at(-1) ?? { s: 'all' }) ? undefined : destView(key)
  const goDest = (key: string) => {
    const v = destView(key)
    if (v) showDest(key, v)
  }
  return {
    view,
    go,
    openFolder,
    openItem,
    itemView,
    routeOf,
    originOf,
    siblingsOf,
    toSibling,
    peek,
    setPeek,
    peekItem,
    peekInfo,
    peekUrl,
    setPeekUrl,
    peekView,
    setPeekView,
    openRef,
    openPage,
    destView,
    opened,
    forget,
    appScreens,
    goDest,
  }
}
