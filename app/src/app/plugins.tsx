import { type Accessor, createEffect, createMemo, createSignal, getOwner, runWithOwner } from 'solid-js'
import type { Band, FolderItemPage, Json, OpenOptions, PageApi, PickOptions, Side } from '../../plugins/sdk'
import type { Backend, PluginWork } from '../backend'
import type { UrlPreview } from '../editor/NoteEditor'
import type { Selection } from './selection'
import type { OpenIn } from '../shell/tabs/newTab'
import { Presence } from '@patchouli/motion'
import { type Host, HostProvider, Toast, type ToastInit, type ToastLevel, useDelayed } from '@patchouli/ui'
import { Picker } from '../shell/search/Picker'
import { type Item, type Library, type Suggestion, withChanged, withSuggestions } from '../model/library'
import { flush as flushWrites } from '../model/persist'
import { BUILTIN_NOTES } from '../plugins/builtin'
import { type PluginItems, createPluginItems } from '../plugins/libraryItem'
import { type UiApi, type UiItem, uiItemOf } from '../plugins/ui'
import { isFolderItem } from '../model/folder'
import { NO_OWN, NO_PAGE } from '../plugins/ops'
import { clashTarget } from '../plugins/labels'
import type { Blocker, ItemUiHost, MenuGroup, PluginStatus, ScreenInfo } from '../plugins/types'
import type { SmartFolder } from '../model/smartFolder'
import type { View } from './view'
import { noteSyntax as syntaxFor } from '../editor/codeView'
import { embedOf as embedFor } from '../editor/embed'
import { messageOf } from './notice'

// プラグインを読み直すときに待つもの
const workCount = (w?: PluginWork) => (w ? w.thumbnails.length + w.waveforms.length + w.inspections.length : 0)

/** 読み直した一覧のうち、中身が前と同じものは前のものを使う。変わっていない画面を作り直さないため */
const sameAs = <T,>(prev: readonly T[], next: T[]): T[] => {
  const was = new Map(prev.map((p) => [JSON.stringify(p), p]))
  return next.map((n) => was.get(JSON.stringify(n)) ?? n)
}

/** 待っている書き込みを終えてから読み込み直す。 */
export const reload = () => void flushWrites().finally(() => window.location.reload())

const screenView = (s: ScreenInfo, from: 'menu' | 'screen', items: string[], state?: Json): View => ({
  s: 'screen',
  plugin: s.plugin,
  id: s.id,
  from,
  ...(items.length && { items }),
  ...(state !== undefined && { state }),
})

export interface PluginsDeps {
  backend: Backend
  /** 画面が読む形のライブラリ。 */
  lib: Accessor<Library>
  /** ライブラリの値。作り直したものを setLib に渡す */
  value: Accessor<Library>
  setLib: (l: Library) => void
  screens: Accessor<ScreenInfo[]>
  setScreens: (s: ScreenInfo[]) => void
  setSmartFolders: (f: SmartFolder[]) => void
  selection: Selection
  go: (v: View, o?: OpenIn) => void
  /** 素材かノートを開く画面。 */
  itemView: (id: string) => View | undefined
  /** 重ねて表示で開く。 */
  peekItem: (id: string) => void
  peekOpen: (v: View) => void
  /** 読み込み直したライブラリに重ねる自動分類の提案。 */
  suggestions: () => Record<string, Suggestion> | undefined
  notify: (message: string, level: ToastLevel, more?: Pick<ToastInit, 'action'>) => void
  failOpen: (e: unknown) => void
  /** いま操作しているウィンドウ。プラグインが出す素材選びをそこに出す。 */
  hostNow: () => Host
}

/** anchor はメニューを開いたボタン。開いている間にもう一度押すと閉じる。 */
export interface MenuAt {
  x: number
  y: number
  anchor?: Element
  /** 一覧のカードから開いたとき。一覧で効くショートカットをメニューに出す */
  list?: boolean
  /** メニューを出さずに、名前の変更から始める */
  rename?: boolean
}

/** プラグインの右クリックのメニュー・画面・読み込み直しと形式の衝突の知らせ。 */
export function createPlugins(d: PluginsDeps) {
  const { backend, lib, value, setLib, screens, setScreens, setSmartFolders, selection } = d
  const { go, notify, failOpen } = d
  const openWith = (v: View, opts: OpenOptions | undefined) =>
    opts?.peek ? d.peekOpen(v) : go(v, { newTab: opts?.newTab })
  const copy = (text: string, done: string) =>
    navigator.clipboard.writeText(text).then(
      () => notify(done, 'success'),
      (e: unknown) => notify(`コピーに失敗しました：${messageOf(e)}`, 'error'),
    )
  const [menu, setMenu] = createSignal<MenuAt & { ids: string[] }>()
  const [menuPlugins, setMenuPlugins] = createSignal<MenuGroup[]>()
  // 選んでいないものを右クリックしたときは、選択を外してそれだけにかける
  const openMenu = (id: string, at: MenuAt) => {
    if (at.anchor && menu()?.anchor === at.anchor) {
      setMenu(undefined)
      return
    }
    const ids = selection.has(id) && !at.rename ? selection.ids() : [id]
    if (!selection.has(id) && !at.rename) selection.clear()
    const m = { ids, ...at }
    setMenu(m)
    setMenuPlugins(undefined)
    if (!backend.itemMenu) return
    backend.itemMenu(ids).then(
      (es) => menu() === m && setMenuPlugins(es),
      (e: unknown) => console.warn('プラグインのメニューを読めない', e),
    )
  }
  const [menuResult, setMenuResult] = createSignal<{ title: string; rows: { label: string; value: string }[] }>()
  const runPlugin = (ids: string[], plugin: string, entry: string) => {
    const label = menuPlugins()
      ?.find((g) => g.plugin === plugin)
      ?.items.find((e) => e.id === entry)?.label
    return backend.runItemMenu?.(ids, plugin, entry).then(
      (r) => {
        if (r.items.length) setLib(withChanged(value(), r.items, []))
        if (r.copy !== undefined)
          navigator.clipboard
            .writeText(r.copy)
            .catch((e: unknown) => notify(`コピーに失敗しました：${messageOf(e)}`, 'error'))
        if (r.failed.length) {
          console.warn('プラグインが頼んだ処理のうち、できなかったもの', r.failed)
          notify(`プラグインの処理の一部に失敗しました：${r.failed[0]}`, 'error')
        } else if (r.output && 'toast' in r.output) notify(r.output.toast, r.output.level ?? 'info')
        else if (r.saved) notify(`「${r.saved}」に書き出しました`, 'success')
        if (r.output && 'overlay' in r.output)
          setMenuResult({ title: r.output.overlay.title ?? label ?? 'プラグインの結果', rows: r.output.overlay.rows })
        if (r.output && 'screen' in r.output) {
          const { id, state } = r.output.screen
          const s = screens().find((x) => x.plugin === plugin && x.id === id && !x.folder)
          if (s) go(screenView(s, 'menu', ids, state))
          else notify(`プラグインの画面「${id}」が見つかりません`, 'error')
        }
      },
      (e: unknown) => notify(`プラグインの処理に失敗しました：${messageOf(e)}`, 'error'),
    )
  }

  const [picking, setPicking] = createSignal<{ opts: PickOptions; host: Host; resolve: (ids: string[]) => void }>()
  const pickItems = (opts?: PickOptions) =>
    new Promise<string[]>((resolve) => {
      picking()?.resolve([])
      setPicking({ opts: opts ?? {}, host: d.hostNow(), resolve })
    })
  const picked = (ids: string[]) => {
    const p = picking()
    setPicking(undefined)
    p?.resolve(ids)
  }
  /** プラグインの api.pickItems で出す素材選び。 */
  const itemPicker = () => (
    <Presence when={picking()} keyed>
      {(p) => (
        <HostProvider value={() => p.host}>
          <Picker
            lib={lib()}
            search={backend.search}
            pick={{ title: p.opts.title, exts: p.opts.exts, multiple: p.opts.multiple }}
            onPick={(it) => picked([it.id])}
            onPickMany={(its) => picked(its.map((it) => it.id))}
            onClose={() => picked([])}
          />
        </HostProvider>
      )}
    </Presence>
  )
  /** プラグインの WASM と、そのプラグインの画面を開く口。open は拡張フォルダを開く所で、画面は自分のペインに開くものを渡す。 */
  const pageOf = (plugin: string, open: (v: View, opts: OpenOptions | undefined) => void = openWith): PageApi => ({
    ...(backend.pageApi?.(plugin) ?? NO_PAGE),
    openScreen: (id, opts) => {
      const s = screens().find((x) => x.plugin === plugin && x.id === id && !x.folder)
      if (!s) throw new Error(`プラグインの画面「${id}」が見つかりません`)
      openWith(screenView(s, 'screen', opts?.items ?? [], opts?.state), s.tab ? opts : undefined)
    },
    openFolder: (id, opts) => {
      if (!d.lib().folderBy.has(id)) throw new Error(`ID「${id}」のフォルダが見つかりません`)
      open({ s: 'folder', id, ...(opts?.state !== undefined && { state: opts.state }) }, opts)
    },
    open: (id, opts) => {
      const to = d.itemView(id)
      if (!to) throw new Error(`項目「${id}」が見つかりません`)
      if (opts?.peek) d.peekItem(id)
      else open(to, opts)
    },
    openTag: (tag, opts) => open({ s: 'tag', tag }, opts),
    openSettings: (opts) => {
      const p = statuses().find((x) => x.id === plugin)
      if (!p) throw new Error(`プラグイン「${plugin}」が見つかりません`)
      open({ s: 'plugin', id: p.id, dev: p.dev, name: p.name }, opts)
    },
    pickItems,
    inspection: async (id) => {
      const s = (await backend.itemInspections?.(id))?.find((x) => x.plugin === plugin)
      return s && { rows: s.rows, ...(s.data !== undefined && { data: s.data }) }
    },
    toast: (message, opts) => notify(message, opts?.level ?? 'info', opts?.action && { action: opts.action }),
  })
  // プラグインに渡す項目の一覧は、初めて使うときに作り、アプリを閉じるまで持つ
  const owner = getOwner()
  let made: PluginItems | undefined
  const pluginItems = () => (made ??= runWithOwner(owner, () => createPluginItems(lib())))
  const itemsApi = {
    libraryItems: () => [...pluginItems().all()],
    findItem: (id: string) => pluginItems().find(id),
    onItemsChange: (fn: () => void) => pluginItems().onChange(fn),
  }
  /** フォルダの素材の詳細表示に足す口。 */
  const folderItemPage = (plugin: string, band: Band, side: Side): FolderItemPage => ({
    ...pageOf(plugin),
    ...itemsApi,
    band,
    side,
  })
  const embedHost = () => ({
    format: (ext: string) => lib().formats.get(ext),
    view: backend.itemView,
    waveform: backend.waveform,
    ui: backend.uiApi,
    uiUrl: backend.uiUrl,
    linkOf: backend.linkOf,
  })
  const embedOf = (it: Item) => embedFor(it, embedHost())
  const urlPreviewOf = async (url: string): Promise<UrlPreview> => {
    const [page, thumb] = await Promise.all([
      backend
        .linkOf?.(url, 'details')
        .page()
        .catch(() => undefined),
      backend.linkThumb?.(url).catch(() => undefined),
    ])
    return { title: page?.title, thumb }
  }
  /** 設定に合わせて、内蔵ブラウザか既定のアプリで開く。内蔵ブラウザの画面は web で開く。 */
  const openUrl = async (url: string, web: (v: View) => void = go) => {
    const s = await backend.appSettings?.get().catch(() => undefined)
    if (s?.linkOpen === 'builtin' || !backend.openUrl) web({ s: 'web', url })
    else await backend.openUrl(url).catch(failOpen)
  }

  const [plugged, setPlugged] = createSignal(0)
  const noteSyntax = createMemo(() => {
    plugged()
    return syntaxFor(backend.notes?.() ?? BUILTIN_NOTES, {
      uiUrl: backend.uiUrl,
      own: (p) => backend.ownApi?.(p) ?? NO_OWN,
      renderCode: backend.renderCode,
      fetch: backend.pluginFetch,
    })
  })
  /** プラグインをその場で読み直せないとき、アプリ全体の再読み込みを促す知らせ */
  const [stale, setStale] = createSignal(false)
  const reloadNotice = () => (
    <Presence when={stale()}>
      {() => (
        <Toast
          toast={{
            level: 'info',
            icon: 'reload',
            message: 'プラグインの変更は、画面の再読み込み後に反映されます',
            action: { label: '再読み込み', run: reload },
          }}
          onDismiss={() => setStale(false)}
        />
      )}
    </Presence>
  )
  const [reloading, setReloading] = createSignal<{ step: 'ask' | 'wait' | 'load'; work?: number; quiet?: boolean }>()
  // すぐ終わる読み込みで画面を暗くしないよう、読み込んでいるあいだの表示は時間がかかったときだけ出す
  const slowLoad = useDelayed(() => reloading()?.step === 'load' && !reloading()?.quiet, '--delay-busy')
  /** 出している再読み込みの表示 */
  const shownReload = () => {
    const r = reloading()
    return r && (r.step !== 'load' || slowLoad()) ? r : undefined
  }
  let answer: ((a: 'wait' | 'stop') => void) | undefined
  /** quiet のときは、読み込んでいるあいだの表示を出さない。 */
  const reloadPlugins = async (quiet?: boolean) => {
    if (!backend.reloadPlugins) {
      setStale(true)
      return
    }
    if (reloading()) return
    const work = workCount(await backend.pluginWork?.())
    let wait = true
    if (work > 0) {
      setReloading({ step: 'ask', work })
      const a = await new Promise<'wait' | 'stop'>((r) => (answer = r))
      answer = undefined
      wait = a === 'wait'
    }
    setReloading({ step: wait && work > 0 ? 'wait' : 'load', quiet })
    const stopWork = backend.watchWork?.(
      (w) => reloading()?.step === 'wait' && setReloading({ step: 'wait', work: workCount(w) }),
    )
    try {
      const o = await backend.reloadPlugins(wait)
      const suggestions = d.suggestions()
      setLib(suggestions ? withSuggestions(o.lib, suggestions) : o.lib)
      setScreens(sameAs(screens(), o.screens ?? []))
      setSmartFolders(o.smartFolders)
      setPlugged(plugged() + 1)
      if (o.problems.length) {
        console.warn('読めなかったもの', o.problems)
        notify(`${o.problems.length} 件を読み込めませんでした`, 'error')
      }
    } catch (e) {
      notify(`プラグインの読み込みに失敗しました：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      stopWork?.()
      setReloading(undefined)
    }
  }

  const openPlugin = (p: Blocker) => go({ s: 'plugin', id: p.id, dev: p.dev, name: p.name })
  const blockerOf = async (ext: string): Promise<Blocker | undefined> => {
    const report = await backend.plugins()
    const of = report.plugins.filter((p) => p.formats.includes(ext))
    return (
      of.find((p) => p.state === 'disabled' && !p.dev) ??
      of.find((p) => p.state === 'disabled') ??
      of.find((p) => p.state === 'blocked')
    )
  }
  const setEnabled = backend.pluginActions?.setEnabled
  const enablePlugin =
    setEnabled &&
    (async (p: Blocker) => {
      await setEnabled(p.id, p.dev, true)
      await reloadPlugins(true)
    })
  const makeUi = backend.uiApi
  const viewUi =
    makeUi &&
    ((item: UiItem, plugin: string, band: Band, side: Side): UiApi => {
      const a = makeUi(item, plugin)
      return isFolderItem(item.ext) ? { ...a, page: folderItemPage(plugin, band, side) } : a
    })
  const viewHost = backend.itemView && {
    view: backend.itemView,
    ui: viewUi,
    waveform: backend.waveform,
    details: backend.itemDetails,
    linkOf: backend.linkOf,
    browser: backend.browser,
    openUrl: backend.openUrl && ((url: string) => void backend.openUrl?.(url).catch(failOpen)),
    openLink: (url: string, web?: (v: View) => void) => void openUrl(url, web),
  }
  const { uiApi, uiUrl, itemView, linkOf } = backend
  const itemUi: ItemUiHost = {
    ui:
      uiApi &&
      uiUrl &&
      ((it, ui) => ({
        url: uiUrl(ui),
        api: uiApi(uiItemOf(it), ui.plugin),
      })),
    link:
      itemView &&
      linkOf &&
      (async (it) => {
        const v = await itemView(it.id)
        return v?.kind === 'link' ? linkOf(v.url, 'hover').ui : undefined
      }),
  }

  // 読み込むまで clashes() と clashNotice() は保留になるので、読むところを <Loading> で囲む
  const report = createMemo(() => {
    plugged()
    return backend.plugins().catch(() => undefined)
  })
  // 拡張フォルダのカードは読み込みを待たずに出すので、届いたものを写して読む
  const [statuses, setStatuses] = createSignal<PluginStatus[]>([])
  createEffect(
    () => report(),
    (r) => {
      setStatuses(r?.plugins ?? [])
    },
  )
  const [ignoredClash, setIgnoredClash] = createSignal<ReadonlySet<string>>(new Set())
  const clashes = createMemo(() => {
    const r = report()
    return (r?.conflicts ?? []).flatMap((c) => {
      const key = `${c.type}:${c.value}`
      if (c.picked || ignoredClash().has(key)) return []
      const by = r?.plugins.filter((p) => c.plugins.includes(p.id)) ?? []
      const chosen = by.find((p) => p.id === c.chosen)
      return chosen ? [{ ...c, key, by, chosen }] : []
    })
  })
  const clashNotice = () => {
    const [c, ...rest] = clashes()
    if (!c) return undefined
    const skip = () => setIgnoredClash(new Set([...ignoredClash(), c.key]))
    const names = c.by.map((p) => `「${p.name}」`).join('')
    const more = rest.length ? `（ほか ${rest.length} 件）` : ''
    return (
      <Toast
        toast={{
          level: 'warning',
          message: `${clashTarget(c.type, c.value)}に複数のプラグイン（${names}）が対応しているため、「${c.chosen.name}」を使用しています${more}`,
          action: { label: '修正', run: () => openPlugin(c.chosen) },
        }}
        onDismiss={skip}
      />
    )
  }
  return {
    copy,
    menu,
    setMenu,
    menuPlugins,
    openMenu,
    menuResult,
    setMenuResult,
    runPlugin,
    embedHost,
    embedOf,
    urlPreviewOf,
    noteSyntax,
    pageOf,
    /** プラグインに渡す項目の一覧と、その変更の知らせ。 */
    itemsApi,
    folderItemPage,
    plugged,
    reloadNotice,
    itemPicker,
    reloading: shownReload,
    reloadPlugins,
    answerReload: (a: 'wait' | 'stop') => answer?.(a),
    blockerOf,
    enablePlugin,
    openPlugins: (p?: Blocker) => (p ? openPlugin(p) : go({ s: 'plugins' })),
    /** 入れてあるプラグイン。読み込むまでは空 */
    pluginOf: (id: string) => statuses().find((p) => p.id === id),
    viewHost,
    itemUi,
    clashes,
    clashNotice,
  }
}
