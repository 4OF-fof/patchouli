import {
  For,
  Loading,
  Show,
  createEffect,
  createMemo,
  createSignal,
  flush,
  onCleanup,
  onSettled,
  untrack,
} from 'solid-js'
import type { Backend, Orphan, ThumbApplied } from './backend'
import type { RemoteAsk, RemotePermission } from './backend/types'
import { RemoteAskDialog } from './shell/dialogs/RemoteAskDialog'
import { DropZone } from './shell/overlays/DropZone'
import { ReloadDialog } from './shell/dialogs/ReloadDialog'
import { MenuResultDialog } from './shell/dialogs/MenuResultDialog'
import { OrphanDialog } from './shell/dialogs/OrphanDialog'
import { TagGoneDialog, TagMergeDialog } from './shell/dialogs/TagDialogs'
import { Presence } from '@patchouli/motion'
import { type Host, HostProvider, Toast } from '@patchouli/ui'
import {
  type SidebarEntry,
  type SidebarSlot,
  Frame,
  PaneMenu,
  Sidebar,
  Stage,
  TabStrip,
  rememberBackground,
  swappedIn,
  watchPopouts,
  watchViewport,
} from '@patchouli/frame'
import { Peek } from './shell/overlays/Peek'
import { ItemMenu } from './shell/overlays/ItemMenu'
import { type Library, hasTag, tagClash } from './model/library'
import type { SmartFolder } from './model/smartFolder'
import { FormatsProvider } from './plugins/formats'
import type { ScreenInfo } from './plugins/types'
import { HoverHostProvider } from './media/HoverPreview/HoverPreview'
import { type Into, asNewTab, inNewTab } from './shell/tabs/newTab'
import { Search, type SearchMode } from './shell/search/Search'
import { PopoutWindow } from './shell/frame/PopoutWindow'
import { schemes } from './model/colorScheme'
import { applyPrefs, paperOf, prefs, setPrefs, themeOf } from './model/prefs'
import { flush as flushWrites } from './model/persist'
import { createSelection } from './app/selection'
import { SelectionProvider } from './media/Selection/Selection'
import { ItemMenuProvider, ThumbMakingProvider, ThumbSeenProvider } from './media/Thumb/Thumb'
import { LibrariesDialog } from './shell/dialogs/LibrariesDialog'
import type { NoteEditorApi } from './editor/NoteEditor'
import { hostOf } from './plugins/links'
import { TabView } from './shell/tabs/TabView'
import { SidebarFoot } from './shell/sidebar/SidebarFoot'
import { createBackground } from './app/background'
import { createEdits } from './app/edits'
import { createNavigation, destViewOf } from './app/navigation'
import { createNotice, messageOf } from './app/notice'
import { type Services, ServicesProvider } from './app/services'
import { ActionsProvider, createActions } from './shell/actions'
import { OverlayHost, OverlayProvider, confirmOn, createOverlay } from './shell/overlay'
import { createPlugins, reload } from './app/plugins'
import { createLibraryState } from './app/state'
import { type Tab, type View, createViews, savedView } from './app/view'
import { pageOf } from './pages'
import { PageProvider } from './shell/page'
import { MAIN_WIN, createWorkspace } from './app/workspace'

export interface AppProps {
  lib: Library
  backend: Backend
  pinnedProjects?: string[]
  pinnedTags?: string[]
  smartFolders?: SmartFolder[]
  orphans?: Orphan[]
  location?: string
  libraryName?: string
  notice?: string
  screens?: ScreenInfo[]
}

const REVEAL_LABEL = /Mac/.test(navigator.userAgent)
  ? 'Finder で表示'
  : /Windows/.test(navigator.userAgent)
    ? 'エクスプローラーで表示'
    : 'フォルダを開く'

const showPrefs = () => {
  applyPrefs(prefs())
  rememberBackground(paperOf(prefs()))
}

const toggleTheme = () => setPrefs({ theme: themeOf(prefs()) === 'light' ? 'dark' : 'light' })

// サイドバーの固定は全ウィンドウで共通にする
const sidebarOpen = () => prefs().sidebarPinned
const setSidebarOpen = (open: boolean) => setPrefs({ sidebarPinned: open })

export function App(props: AppProps) {
  const backend = props.backend
  const overlay = createOverlay()
  const actions = createActions()
  const notice = createNotice((t) => overlay.toaster.show(t))
  const { notify, fail, failLoad, failOpen, persist } = notice
  const changeThumb = (done: Promise<ThumbApplied | null>) =>
    void done.then(
      (applied) =>
        applied && notify(applied === 'jacket' ? 'ジャケットを変更しました' : 'サムネイルを変更しました', 'success'),
      (e: unknown) => notify(`サムネイルの変更に失敗しました：${messageOf(e)}`, 'error'),
    )
  const exportItems = async (ids: string[], host: Host) => {
    const run = backend.exportItems
    if (!run) return
    const ok =
      !backend.sealed ||
      (await confirmOn(
        overlay,
        {
          title: ids.length > 1 ? `${ids.length} 件の項目をエクスポートしますか？` : '項目をエクスポートしますか？',
          description: '秘匿ライブラリの項目を復号して書き出します。書き出したファイルは暗号化されません。',
          confirmLabel: 'エクスポート',
        },
        () => host,
      ))
    if (!ok) return
    try {
      const to = await run(ids)
      if (to) notify(`「${to}」に書き出しました`, 'success')
    } catch (e) {
      notify(`エクスポートに失敗しました：${messageOf(e)}`, 'error')
    }
  }
  const library = createLibraryState({
    lib: props.lib,
    screens: props.screens,
    pinnedProjects: props.pinnedProjects,
    pinnedTags: props.pinnedTags,
    smartFolders: props.smartFolders,
    backend,
    persist,
  })
  const {
    lib,
    setLib,
    screens,
    setScreens,
    pinnedProjects,
    setPinnedProjects,
    pinnedTags,
    setPinnedTags,
    smartFolders,
    setSmartFolders,
    saveState,
  } = library
  const views = createViews({ lib, screens, smartFolders })
  const { labelOf, iconOf, viewOf } = views
  const editors = new Map<number, NoteEditorApi>()
  // 起動時に出す行き先。前回の状態なら、タブを読んでから決める
  const startKey = untrack(prefs).start
  const startAt = (key: string) => {
    const view = untrack(() => destViewOf(key, lib(), screens()))
    return view && { key, view }
  }
  const workspace = createWorkspace({
    start: startKey === 'last' ? undefined : (startAt(startKey) ?? startAt('all')),
    home: () => startAt('all'),
    onNew: (into) => openSearch('search', undefined, into),
    labelOf,
    iconOf,
    notify,
    onTabGone: (id) => editors.delete(id),
  })
  const {
    tabs,
    currentTab,
    setCurrentTab,
    spaces,
    setSpaces,
    spaceOf,
    winOf,
    mainSpace,
    stack,
    setStack,
    eachStack,
    openTab,
    openNewWindow,
    hostOfTab,
    setPaneHint,
    hintOfPane,
    paneMenu,
    setPaneMenu,
    openBeside,
    tabStrip,
    popped,
    setMainStage,
    restoreTabs,
    savedTabs,
    paneLayers,
    destTabs,
    destKey,
    showDest,
  } = workspace
  createEffect(() => [prefs(), schemes()], showPrefs)
  onSettled(() => watchViewport(window))
  onSettled(() => watchPopouts())
  onSettled(() => {
    if (typeof matchMedia !== 'function') return undefined
    const mq = matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', showPrefs)
    return () => mq.removeEventListener('change', showPrefs)
  })
  const selection = createSelection((ids) => deleteItems(ids))
  onSettled(() => {
    if (props.notice) notify(props.notice, 'error')
  })
  const nav = createNavigation({
    backend,
    lib,
    screens,
    selection,
    stack,
    setStack,
    eachStack,
    openTab,
    showDest,
    persist,
    failLoad,
  })
  const {
    view,
    go,
    openGroup,
    openItem,
    peek,
    setPeek,
    peekInfo,
    peekUrl,
    setPeekUrl,
    itemView,
    opened,
    forget,
    appScreens,
    destView,
    goDest,
  } = nav
  const edits = createEdits({
    backend,
    lib,
    setLib,
    pinnedProjects,
    setPinnedProjects,
    pinnedTags,
    setPinnedTags,
    smartFolders,
    setSmartFolders,
    saveState,
    selection,
    eachStack,
    go,
    forget,
    orphans: props.orphans,
    persist,
    notify,
    fail,
    failLoad,
  })
  const {
    recentTags,
    moveItems,
    approveTags,
    tagItems,
    deleteItems,
    renameItem,
    allTags,
    createNote,
    renameTag,
    merging,
    setMerging,
    requestRenameTag,
    deleteTagCover,
    goneTags,
    nextGoneTag,
    orphans,
    setOrphans,
    orphansHeld,
    setOrphansHeld,
    settleOrphan,
    pinItems,
  } = edits
  const background = createBackground({
    backend,
    lib,
    setLib,
    setPinnedProjects,
    setPinnedTags,
    setSmartFolders,
    setOrphans,
    setOrphansHeld,
    currentTab,
    view,
    peek,
    editors,
    approveTags,
    forget,
    notify,
  })
  const { suggestions, drag, making, waves, seenThumbs, activities, flatSub, intoNote } = background
  const [choosing, setChoosing] = createSignal(false)
  const plugins = createPlugins({
    backend,
    lib,
    setLib,
    screens,
    setScreens,
    setPinnedProjects,
    setPinnedTags,
    setSmartFolders,
    selection,
    go,
    openItem,
    suggestions,
    notify,
    failOpen,
  })
  const {
    copy,
    menu,
    setMenu,
    menuPlugins,
    openMenu,
    menuResult,
    setMenuResult,
    runPlugin,
    drawn,
    reloadNotice,
    reloading,
    answerReload,
    hoverHost,
    clashNotice,
  } = plugins

  const chooseLibrary =
    backend.chooseLibrary &&
    (async () => {
      try {
        await flushWrites()
        if (await backend.chooseLibrary?.()) window.location.reload()
      } catch (e) {
        notify(`ライブラリの切り替えに失敗しました：${e instanceof Error ? e.message : String(e)}`, 'error')
      }
    })
  const switchLibrary = backend.libraries ? () => setChoosing(true) : chooseLibrary && (() => void chooseLibrary())
  const [libraryName, setLibraryName] = createSignal(
    props.libraryName ?? props.location?.split(/[\\/]/).at(-1) ?? 'ライブラリ',
  )
  const libraries = backend.libraries
  const renameLibrary = libraries && (async (name: string) => void setLibraryName(await libraries.rename(name)))
  const shell = { location: props.location, libraryName, renameLibrary, switchLibrary }
  const services: Services = { backend, library, views, nav, edits, notice, plugins, background, shell }

  const currentWin = () => winOf(spaceOf(currentTab()))
  const sidebarFor = (k: number, slot: SidebarSlot) => {
    const dest = () => (k === MAIN_WIN ? destKey() : undefined)
    const apps = (): SidebarEntry[] => {
      const all: Pick<SidebarEntry, 'id' | 'label' | 'icon'>[] = [
        { id: 'all', label: 'すべて', icon: 'grid' },
        { id: 'collections', label: 'コレクション', icon: 'collection' },
        { id: 'tags', label: 'タグ', icon: 'hash' },
        ...appScreens().map((s) => ({ id: s.key, label: s.label, icon: s.icon })),
      ]
      return all.map((p) => ({ ...p, current: dest() === p.id, onSelect: () => goDest(p.id) }))
    }
    const pinned = (): SidebarEntry[] => {
      const pending = lib().pending().length
      return [
        ...(pending
          ? [
              {
                id: 'tidy',
                label: '分類の確認',
                icon: 'tag' as const,
                count: pending,
                current: dest() === 'tidy',
                onSelect: () => goDest('tidy'),
              },
            ]
          : []),
        ...pinnedProjects()
          .filter((name) => lib().projects.some((p) => p.name === name))
          .map((name) => ({
            id: `project:${name}`,
            label: name,
            icon: 'project' as const,
            count: lib().inProject(name).length,
            current: dest() === `project:${name}`,
            onSelect: () => goDest(`project:${name}`),
          })),
        ...pinnedTags().map((tag) => ({
          id: `tag:${tag}`,
          label: tag,
          icon: 'hash' as const,
          count: lib().tagGroups().get(tag)?.length ?? 0,
          current: dest() === `tag:${tag}`,
          onSelect: () => goDest(`tag:${tag}`),
        })),
      ]
    }
    return (
      <Sidebar
        class={slot.class}
        head={slot.head}
        apps={apps()}
        pinned={pinned()}
        tabs={<TabStrip {...tabStrip(k)} />}
        foot={
          <SidebarFoot
            library={libraryName()}
            onLibrary={switchLibrary}
            activities={activities()}
            onSettings={() => go({ s: 'settings' })}
            onPlugins={() => go({ s: 'plugins' })}
          />
        }
      />
    )
  }
  // 前に開いていたタブを戻してから、変わるたびに書き出す
  const [tabsRead, setTabsRead] = createSignal(!backend.tabs)
  onSettled(
    () =>
      void backend
        .tabs?.()
        .then((s) => restoreTabs(s, viewOf, destView), failLoad)
        .finally(() => setTabsRead(true)),
  )
  createEffect(
    () => ({ s: savedTabs(savedView), read: tabsRead() }),
    ({ s, read }) => {
      const save = backend.saveTabs
      if (read && save) persist(() => save(s))
    },
  )

  // into があれば、選んだものを新しいタブに開く
  const [searching, setSearching] = createSignal<{ mode: SearchMode; host: Host; into?: Into }>()
  const openSearch = (mode: SearchMode = 'search', host?: Host, into?: Into) =>
    setSearching({ mode, host: host ?? untrack(() => hostOfTab(currentTab())), into })
  onSettled(() =>
    actions.add({
      page: false,
      active: () => true,
      list: () => [
        { id: 'search', label: '検索', icon: 'search', keys: 'Ctrl P', run: () => openSearch() },
        { id: 'tidy', label: '分類の確認を開く', icon: 'tag', keys: 'Ctrl U', run: () => goDest('tidy') },
        { id: 'all', label: 'すべての項目を開く', icon: 'grid', run: () => goDest('all') },
        { id: 'collections', label: 'コレクションを開く', icon: 'collection', run: () => goDest('collections') },
        { id: 'tags', label: 'タグ一覧を開く', icon: 'hash', run: () => goDest('tags') },
        ...appScreens().map((s) => ({
          id: `screen:${s.key}`,
          label: `${s.label}を開く`,
          icon: s.icon,
          run: () => goDest(s.key),
        })),
        { id: 'newNote', label: '新しいノートを作成', icon: 'newNote', keys: 'Ctrl N', run: () => void createNote() },
        {
          id: 'newTab',
          label: '新しいタブを開く',
          icon: 'plus',
          keys: 'Ctrl T',
          run: () => tabStrip(currentWin()).onNew(),
        },
        {
          id: 'sidebar',
          label: 'サイドバーを開く / 閉じる',
          icon: 'sidebar',
          keys: 'Ctrl \\',
          run: () => setSidebarOpen(!sidebarOpen()),
        },
        ...(switchLibrary
          ? [{ id: 'library', label: 'ライブラリを切り替え', icon: 'library' as const, run: switchLibrary }]
          : []),
        { id: 'newWindow', label: '新しいウィンドウを開く', icon: 'external', run: openNewWindow },
        { id: 'plugins', label: 'プラグインを開く', icon: 'plugin', run: () => go({ s: 'plugins' }) },
        { id: 'settings', label: '設定を開く', icon: 'settings', run: () => go({ s: 'settings' }) },
        { id: 'theme', label: 'テーマを切り替え', icon: 'theme', run: toggleTheme },
      ],
    }),
  )
  onSettled(() => window.addEventListener('keydown', actions.onKey))
  onCleanup(() => window.removeEventListener('keydown', actions.onKey))

  const [asks, setAsks] = createSignal<RemoteAsk[]>([])
  const addAsks = (list: RemoteAsk[]) =>
    setAsks((now) => [...now, ...list.filter((a) => !now.some((b) => b.id === a.id))])
  onSettled(() => {
    const r = backend.remote
    if (!r) return undefined
    const stopAsk = r.onAsk((a) => addAsks([a]))
    const stopClosed = r.onAskClosed((id) => setAsks((now) => now.filter((a) => a.id !== id)))
    void r.asks().then(addAsks, failLoad)
    return () => {
      stopClosed()
      stopAsk()
    }
  })
  // 前のタブを戻したあとで開く。先に開くと、戻したタブで消えてしまう
  createEffect(
    () => !!backend.remote && tabsRead(),
    (ready) => {
      const r = backend.remote
      return r && ready ? r.onOpen((id) => asNewTab(() => openItem(id))) : undefined
    },
  )
  const answerAsk = (a: RemoteAsk, permissions: RemotePermission[] | undefined) => {
    setAsks((now) => now.filter((b) => b.id !== a.id))
    void backend.remote
      ?.answer(a.id, permissions)
      .catch((e: unknown) => notify(`接続設定の反映に失敗しました：${messageOf(e)}`, 'error'))
  }

  const [ignored, setIgnored] = createSignal<ReadonlySet<string>>(new Set())
  const ignore = (id: string) => setIgnored(new Set([...ignored(), id]))
  const broken = createMemo(() => {
    const open = new Set([
      ...tabs().flatMap((t) => {
        const v = t.stack().at(-1)
        return v?.s === 'note' ? [v.id] : []
      }),
      peek() ?? '',
    ])
    const l = lib()
    const skip = ignored()
    return l.items.flatMap((it) => {
      if (!it.note || open.has(it.id) || skip.has(it.id)) return []
      const lost = new Set((it.links ?? []).filter((id) => !l.byId.has(id)))
      return lost.size ? [{ note: it, lost: lost.size }] : []
    })
  })
  const brokenMore = () => {
    const n = broken().length - 1
    return n > 0 ? `（ほか ${n} 件のノートにもあります）` : ''
  }
  const brokenNotice = () => (
    <Presence when={broken()[0]}>
      {(b) => (
        <Toast
          toast={{
            level: 'warning',
            message: `「${b().note.name}」に、リンク切れが ${b().lost} 件あります${brokenMore()}`,
            action: { label: '修正', run: () => openItem(b().note.id) },
          }}
          onDismiss={() => ignore(b().note.id)}
        />
      )}
    </Presence>
  )

  /** 引数のない種類は、同じ種類の段を重ねても page を作り直さない */
  const NO_ARGS = new Set<string>(['all', 'blank', 'clist', 'tlist', 'settings', 'plugins'])
  const screenOf = (tab: Tab) => {
    const top = createMemo((): View => tab.stack().at(-1) ?? { s: 'all' }, {
      equals: (a, b) => a === b || (a.s === b.s && NO_ARGS.has(a.s)),
    })
    return (
      <Show when={top()} keyed>
        {(v) => pageOf(v).render(v)}
      </Show>
    )
  }

  /** 重ねて表示で描く page。中で別の page を開いたら、閉じてから今のタブで開く */
  const peekPage = (v: View, close: () => void) => (
    <PageProvider
      value={{
        tab: undefined,
        view: () => v,
        active: () => true,
        open: (to, o) => {
          close()
          if (o?.newTab || inNewTab()) openTab([to])
          else go(to)
        },
        back: close,
      }}
    >
      {pageOf(v).render(v)}
    </PageProvider>
  )

  return (
    <ServicesProvider value={services}>
      <OverlayProvider value={overlay}>
        <ActionsProvider value={actions}>
          <FormatsProvider value={() => lib().formats}>
            <ThumbMakingProvider value={(id) => making.ids().has(id) || waves.ids().has(id)}>
              <ThumbSeenProvider value={seenThumbs ?? (() => () => {})}>
                <ItemMenuProvider value={{ open: openMenu, anchor: () => menu()?.anchor }}>
                  <SelectionProvider value={selection}>
                    <HoverHostProvider value={hoverHost}>
                      <Frame
                        sidebar={(slot) => sidebarFor(MAIN_WIN, slot)}
                        sidebarOpen={sidebarOpen()}
                        onSidebar={setSidebarOpen}
                        toast={
                          <>
                            {reloadNotice()}
                            {brokenNotice()}
                            <Loading>{clashNotice()}</Loading>
                          </>
                        }
                      >
                        <Stage ref={setMainStage}>{paneLayers(mainSpace)}</Stage>
                        {/* プラグインを読み直したあとの知らせから再読み込みしたら、組み込み UI を描き直すため、いまの画面を作り直す */}
                        <For each={[drawn()]}>
                          {() => (
                            <>
                              <For each={destTabs()}>{(t) => <TabView tab={t} ws={workspace} page={screenOf} />}</For>
                              <For each={tabs()}>{(t) => <TabView tab={t} ws={workspace} page={screenOf} />}</For>
                            </>
                          )}
                        </For>
                        <For each={[...popped().keys()]}>{(k) => <PopoutWindow win={k} ws={workspace} />}</For>
                        <Show when={paneMenu()} keyed>
                          {(m) => (
                            <HostProvider value={() => hostOfTab(m.tab)}>
                              <PaneMenu
                                x={m.x}
                                y={m.y}
                                moves={m.moves}
                                onPreview={(to) => setPaneHint(to === undefined ? undefined : hintOfPane(m.space, to))}
                                onMove={(to) => setSpaces(swappedIn(spaces(), m.pane, to))}
                                onClose={() => {
                                  setPaneMenu(undefined)
                                  setPaneHint(undefined)
                                }}
                              />
                            </HostProvider>
                          )}
                        </Show>
                        <Show when={peek()}>
                          {(id) => (
                            <Peek
                              label={lib().byId.get(id())?.name ?? ''}
                              onExpand={() => {
                                const to = id()
                                setPeek(undefined)
                                const before = new Set(tabs())
                                asNewTab(() => openItem(to))
                                flush()
                                const t = tabs().find((x) => !before.has(x))
                                if (t) setCurrentTab(t)
                              }}
                              onSplit={(side) => {
                                const to = id()
                                setPeek(undefined)
                                openBeside(side, () => openItem(to))
                              }}
                              onClose={() => setPeek(undefined)}
                            >
                              <Show when={id()} keyed>
                                {(to) => {
                                  const v = itemView(to)
                                  const shown = v?.s === 'asset' && !peekInfo() ? { ...v, info: false as const } : v
                                  return shown && peekPage(shown, () => setPeek(undefined))
                                }}
                              </Show>
                            </Peek>
                          )}
                        </Show>
                        <Show when={peekUrl()} keyed>
                          {(url) => (
                            <Peek
                              label={hostOf(url) ?? url}
                              onExpand={() => {
                                setPeekUrl(undefined)
                                const before = new Set(tabs())
                                asNewTab(() => go({ s: 'web', url }))
                                flush()
                                const t = tabs().find((x) => !before.has(x))
                                if (t) setCurrentTab(t)
                              }}
                              onSplit={(side) => {
                                setPeekUrl(undefined)
                                openBeside(side, () => go({ s: 'web', url }))
                              }}
                              onOpenDefault={backend.openUrl && (() => void backend.openUrl?.(url).catch(failOpen))}
                              onClose={() => setPeekUrl(undefined)}
                            >
                              {peekPage({ s: 'web', url }, () => setPeekUrl(undefined))}
                            </Peek>
                          )}
                        </Show>
                        <Presence when={reloading()?.step !== 'load' || !reloading()?.quiet ? reloading() : undefined}>
                          {(r) => (
                            <ReloadDialog
                              step={r().step}
                              work={r().work}
                              onWait={() => answerReload('wait')}
                              onStop={() =>
                                r().step === 'ask' ? answerReload('stop') : void backend.stopPluginWork?.()
                              }
                            />
                          )}
                        </Presence>
                        <Show when={!intoNote() && drag()}>
                          {(d) => (
                            <DropZone
                              title={
                                d().files ? `${d().files} 件のファイルを取り込む` : '取り込めるファイルがありません'
                              }
                              sub={
                                !d().files
                                  ? 'ライブラリ内のファイルと空のフォルダは取り込めません'
                                  : d().folders.length
                                    ? 'フォルダはグループとして取り込みます'
                                    : flatSub()
                              }
                            />
                          )}
                        </Show>
                        <Presence when={merging()}>
                          {(m) => (
                            <TagMergeDialog
                              from={m().from}
                              to={m().to}
                              count={lib().items.filter((i) => hasTag(i, m().from)).length}
                              covers={tagClash(lib(), m().from, m().to).covers}
                              onMerge={(keepFrom) => {
                                renameTag(m().from, m().to, keepFrom)
                                setMerging(undefined)
                              }}
                              onRename={(to) => requestRenameTag(m().from, to)}
                              onClose={() => setMerging(undefined)}
                            />
                          )}
                        </Presence>
                        <Presence when={goneTags()[0]} keyed>
                          {(t) => <TagGoneDialog tag={t} onDelete={() => deleteTagCover(t)} onClose={nextGoneTag} />}
                        </Presence>
                        <Presence when={!orphansHeld() && orphans().length > 0}>
                          {() => (
                            <OrphanDialog
                              orphans={orphans()}
                              onRelink={(meta, to) =>
                                settleOrphan(meta, backend.relinkMeta && (() => backend.relinkMeta!(meta, to)))
                              }
                              onDiscard={(meta) =>
                                settleOrphan(meta, backend.discardMeta && (() => backend.discardMeta!(meta)))
                              }
                              onClose={() => setOrphansHeld(true)}
                            />
                          )}
                        </Presence>
                        <Presence when={asks()[0]} keyed>
                          {(a) => <RemoteAskDialog ask={a} onAnswer={(p) => answerAsk(a, p)} />}
                        </Presence>
                        <Presence when={menuResult()} keyed>
                          {(r) => (
                            <MenuResultDialog
                              title={r.title}
                              rows={r.rows}
                              onCopy={(v) => void copy(v, 'コピーしました')}
                              onClose={() => setMenuResult(undefined)}
                            />
                          )}
                        </Presence>
                        <Presence when={menu()} keyed>
                          {(m) => {
                            const its = () => m.ids.flatMap((id) => lib().byId.get(id) ?? [])
                            const ids = () => its().map((it) => it.id)
                            const one = () => (its().length === 1 ? its()[0]?.id : undefined)
                            const { revealItem: reveal, openItemDefault: openDefault, itemPath } = backend
                            // 右クリックしたタブの窓に出す
                            const host = untrack(() => hostOfTab(currentTab()))
                            return (
                              <Show when={its().length}>
                                <HostProvider value={() => host}>
                                  <ItemMenu
                                    items={its()}
                                    x={m.x}
                                    y={m.y}
                                    anchor={m.anchor}
                                    onScreen={!!m.anchor}
                                    keys={m.list}
                                    rename={m.rename}
                                    pinned={ids().filter((id) => lib().pins.includes(id)).length}
                                    tags={allTags()}
                                    recentTags={recentTags()}
                                    plugins={menuPlugins()}
                                    revealLabel={REVEAL_LABEL}
                                    onOpen={() => one() && openItem(one()!)}
                                    onOpenInTab={() => one() && asNewTab(() => openItem(one()!))}
                                    onPeek={() => {
                                      setPeekUrl(undefined)
                                      setPeek(one())
                                    }}
                                    onRename={(name) => one() && renameItem(one()!, name)}
                                    onOpenDefault={
                                      openDefault && (() => one() && void openDefault(one()!).catch(failOpen))
                                    }
                                    openDefaultDisabled={backend.sealed}
                                    onReveal={reveal && (() => one() && void reveal(one()!).catch(failOpen))}
                                    onMove={(to) => moveItems(ids(), to)}
                                    onTag={(tag, on) => tagItems(ids(), tag, on)}
                                    onPin={(on) => pinItems(ids(), on)}
                                    onCopyPath={
                                      itemPath &&
                                      (() =>
                                        void Promise.all(ids().map(itemPath)).then(
                                          (ps) =>
                                            copy(
                                              ps.join('\n'),
                                              ps.length > 1
                                                ? `${ps.length} 件のパスをコピーしました`
                                                : 'パスをコピーしました',
                                            ),
                                          (e: unknown) => notify(`コピーに失敗しました：${messageOf(e)}`, 'error'),
                                        ))
                                    }
                                    onCopyName={() =>
                                      void copy(
                                        its()
                                          .map((it) => it.name)
                                          .join('\n'),
                                        its().length > 1
                                          ? `${its().length} 件の名前をコピーしました`
                                          : '名前をコピーしました',
                                      )
                                    }
                                    onThumbPick={
                                      backend.pickThumb && (() => one() && changeThumb(backend.pickThumb!(one()!)))
                                    }
                                    onThumbPaste={
                                      backend.pasteThumb && (() => one() && changeThumb(backend.pasteThumb!(one()!)))
                                    }
                                    onThumbClear={
                                      backend.clearThumb &&
                                      (() =>
                                        one() &&
                                        void backend.clearThumb!(one()!).catch((e: unknown) =>
                                          notify(`サムネイルの変更に失敗しました：${messageOf(e)}`, 'error'),
                                        ))
                                    }
                                    onExport={backend.exportItems && (() => void exportItems(ids(), host))}
                                    onPlugin={(plugin, entry) => void runPlugin(ids(), plugin, entry)}
                                    onDelete={backend.deleteItem && (() => deleteItems(ids()))}
                                    onClose={() => menu() === m && setMenu(undefined)}
                                  />
                                </HostProvider>
                              </Show>
                            )
                          }}
                        </Presence>
                        {/* 検索から「新しいタブを開く」などで開き直したときは、入力を残さず作り直す */}
                        <Presence when={searching()} keyed>
                          {(s) => (
                            <HostProvider value={() => s.host}>
                              <Search
                                mode={s.mode}
                                lib={lib()}
                                search={backend.search}
                                actions={actions.actions}
                                recent={opened()}
                                contentSearch={backend.contentSearch}
                                autoTag={backend.autoTag}
                                onOpenProject={(name) => go({ s: 'project', name })}
                                onOpenGroup={openGroup}
                                onOpenTag={(tag) => go({ s: 'tag', tag })}
                                onOpenItem={(id, at) => openItem(id, undefined, at)}
                                onCreate={(name) => void createNote(name)}
                                open={(f) => {
                                  const into = s.into
                                  if (into) asNewTab(f, into)
                                  else f()
                                }}
                                onClose={() => setSearching(undefined)}
                              />
                            </HostProvider>
                          )}
                        </Presence>
                        <Presence when={choosing() && backend.libraries}>
                          {(l) => (
                            <LibrariesDialog
                              libraries={l()}
                              onChoose={chooseLibrary}
                              onReopen={reload}
                              onClose={() => setChoosing(false)}
                            />
                          )}
                        </Presence>
                      </Frame>
                    </HoverHostProvider>
                  </SelectionProvider>
                </ItemMenuProvider>
              </ThumbSeenProvider>
            </ThumbMakingProvider>
          </FormatsProvider>
          <OverlayHost state={overlay} />
        </ActionsProvider>
      </OverlayProvider>
    </ServicesProvider>
  )
}
