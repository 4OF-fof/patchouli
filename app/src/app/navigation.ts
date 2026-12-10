import { type Accessor, createEffect, createSignal, onCleanup, onSettled } from 'solid-js'
import type { Backend } from '../backend'
import type { Selection } from './selection'
import type { BandSibling } from '@patchouli/frame'
import { type OpenIn, openIn } from '../shell/tabs/newTab'
import { type Folder, extensionOf } from '../model/folder'
import { type Item, type Library, samePlace } from '../model/library'
import { later } from '../model/persist'
import { screenStart } from '../model/prefs'
import type { ScreenInfo } from '../plugins/types'
import { assetId, assetListOf, entryIndex } from '../pages/asset/position'
import { screenOfView } from '../pages/screen'
import { type AppScreen, type Tab, type View, sameView } from './view'

export interface NavigationDeps {
  backend: Backend
  lib: Accessor<Library>
  screens: Accessor<ScreenInfo[]>
  selection: Selection
  stack: () => View[]
  /** 操作しているタブのある窓の番号。Peek はこの窓に出す */
  winNow: () => number
  /** 画面の外（検索・コマンドなど）から v を開く。 */
  openOutside: (v: View) => void
  /** 今も開ける画面か。開けなければ undefined、中身を合わせるなら直した画面を返す */
  keep: (v: View) => View | undefined
  openTab: (views: View[]) => void
  /**
   * サイドバーの行き先を出す。key は行き先の名前、v は初めて出すときの画面。fresh なら、すでにある行き先も v で作り直す。
   * again なら、出している行き先を最初の画面に戻す
   */
  showDest: (key: string, v: View, fresh?: boolean, again?: boolean) => void
  persist: (job: () => Promise<void>) => void
  failLoad: (e: unknown) => void
}

const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

const FIXED_DESTS: Partial<Record<string, View>> = {
  all: { s: 'all' },
  collections: { s: 'clist' },
  tags: { s: 'tlist' },
  tidy: { s: 'tidy' },
  trash: { s: 'trash' },
}

/** 行き先の名前の画面。プラグインの行き先は、なくなっていたら undefined。 */
export function destViewOf(key: string, screens: ScreenInfo[]): View | undefined {
  const fixed = FIXED_DESTS[key]
  if (fixed) return fixed
  const screen = screens.find((s) => screenStart(s.plugin, s.id) === key)
  return screen && { s: 'screen', plugin: screen.plugin, id: screen.id }
}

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
  const { backend, lib, screens, selection, stack, winNow, openOutside, keep, openTab, showDest, persist, failLoad } = d

  const go = (v: View, o?: OpenIn) => {
    // タブで開けない画面は、アプリと同じく 1 つだけ持つ画面を作り直して出す
    if (v.s === 'screen' && screenOfView(screens(), v)?.tab === false) {
      showDest(screenStart(v.plugin, v.id), v, true)
      return
    }
    openIn(
      o,
      v,
      (vs) => openTab([...stack(), ...vs]),
      () => openOutside(v),
    )
  }
  const assetsIn = (ids: string[]) => ids.filter((x) => lib().byId.get(x)?.note === false)
  /** list は前後に並べる項目。live を渡すと、前後の並びをライブラリが変わるたびに live で作り直す */
  const itemView = (id: string, list?: string[], o?: { at?: number; live?: () => string[] }): View | undefined => {
    const it = lib().byId.get(id)
    if (!it) return undefined
    if (it.note) return { s: 'note', id }
    if (lib().formats.get(it.ext)?.archive) return { s: 'archive', id, name: it.name, path: '' }
    const l = assetsIn(list ?? [id])
    const live = o?.live
    return {
      s: 'asset',
      list: l,
      index: Math.max(0, l.indexOf(id)),
      at: o?.at,
      ...(live && { live: () => assetsIn(live()) }),
    }
  }
  const openFolder = (id: string, o?: OpenIn) => go({ s: 'folder', id }, o)
  /** at は、内容での検索で当たった区間の始まり（秒） */
  const openItem = (id: string, o?: OpenIn & { at?: number }) => {
    const v = itemView(id, undefined, { at: o?.at })
    if (v) go(v, o)
  }
  /** パンくずの段から切り替えられる、同じ種類の仲間。来た道によらず、その段の画面だけで決める */
  const siblingItems = (v: View): Item[] | undefined => {
    if (v.s === 'asset') {
      const list = assetListOf(v)[0]().flatMap((id) => lib().byId.get(id) ?? [])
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
      const it = v.items[entryIndex(v)]
      return it ? archiveViews(it.archive, dirOf(it.path)) : []
    }
    const id = v.s === 'note' ? v.id : v.s === 'asset' ? assetId(v) : undefined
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
      v.s === 'note' ? v.id : v.s === 'asset' ? assetId(v) : v.s === 'entry' ? v.items[entryIndex(v)]?.id : undefined
    const folder = v.s === 'folder' ? lib().folderBy.get(v.id) : undefined
    const kin = !folder
      ? undefined
      : folder.type === null
        ? lib()
            .foldersIn({ folder: folder.parent })
            .filter((f) => f.type === null)
        : extensionOf(folder) && v.s === 'folder' && v.list
          ? lib().extensions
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
              v.s === 'asset' ? { live: v.live } : undefined,
            )
    if (to) t.setStack([...t.stack().slice(0, i), to])
  }
  /** 重ねて表示（Peek）の段。中で開いたものを積み、閉じているあいだは undefined */
  const [peek, setPeek] = createSignal<View[]>()
  /** Peek を出す窓。開いたときに操作していた窓にする */
  const [peekWin, setPeekWin] = createSignal(0)
  const peekOpen = (v: View) => {
    setPeekWin(winNow())
    setPeek([v])
  }
  const peekPush = (v: View) => setPeek((s) => [...(s ?? []), v])
  const peekBack = () => setPeek((s) => (s && s.length > 1 ? s.slice(0, -1) : undefined))
  const closePeek = () => setPeek(undefined)
  /** 操作している画面。Peek を出しているあいだは Peek の画面 */
  const view = (): View => peek()?.at(-1) ?? stack().at(-1) ?? { s: 'all' }
  /** info が false なら、素材の右の情報欄を出さない */
  const peekItem = (id: string, o?: { info?: false }) => {
    const v = itemView(id)
    if (v) peekOpen(v.s === 'asset' && o?.info === false ? { ...v, info: false } : v)
  }

  createEffect(
    () => stack(),
    () => {
      closePeek()
      selection.clear()
    },
  )
  createEffect(
    () => peek(),
    () => selection.clear(),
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
  // 素材を送って見るたびに書かないよう、少し待ってから残す
  const saveOpened = later(1000, () => {
    const list = opened()
    persist(async () => backend.saveOpenHistory?.(list))
  })
  createEffect(
    () => {
      const v = stack().at(-1)
      return v?.s === 'note'
        ? v.id
        : v?.s === 'asset'
          ? assetId(v)
          : v?.s === 'archive' && lib().byId.has(v.id)
            ? v.id
            : undefined
    },
    (id) => {
      const list = opened()
      if (!id || list[0] === id) return
      const next = [id, ...list.filter((x) => x !== id)].slice(0, OPENED)
      setOpened(next)
      saveOpened()
    },
  )
  onCleanup(saveOpened.now)

  // 開けなくなった画面は Peek から外す。タブ・行き先・ピンからはワークスペースが外す
  createEffect(
    () => {
      const p = peek()
      const rest = p?.flatMap((v) => keep(v) ?? [])
      return p && rest && (rest.length !== p.length || rest.some((v, i) => v !== p[i])) ? rest : undefined
    },
    (rest) => {
      if (rest) setPeek(rest.length ? rest : undefined)
    },
  )
  // 消えた項目は選択から外す
  createEffect(
    () => lib().byId,
    (has) => {
      const ids = selection.ids()
      const rest = ids.filter((id) => has.has(id))
      if (rest.length !== ids.length) selection.set(rest)
    },
  )

  const appScreens = (): AppScreen[] =>
    screens()
      .filter((s) => s.app)
      .map((s) => ({ key: screenStart(s.plugin, s.id), label: s.label, icon: s.icon }))

  const destView = (key: string) => destViewOf(key, screens())
  /** パンくずの先頭に出す、タブを開いた元の行き先の画面。設定とプラグインの画面と、なくなった行き先では出さない。 */
  const originOf = (views: View[], key: string | undefined) =>
    key === undefined || ownRoute(views.at(-1) ?? { s: 'all' }) ? undefined : destView(key)
  /** again なら、出している行き先を最初の画面に戻す。サイドバーで押し直したときに使う */
  const goDest = (key: string, again = false) => {
    const v = destView(key)
    if (v) showDest(key, v, false, again)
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
    peekWin,
    peekOpen,
    peekPush,
    peekBack,
    closePeek,
    peekItem,
    destView,
    opened,
    appScreens,
    goDest,
  }
}
