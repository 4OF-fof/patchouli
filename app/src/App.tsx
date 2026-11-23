import {
  For,
  Loading,
  Show,
  children,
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
import { RemoteAskDialog } from './components/dialog/RemoteAskDialog/RemoteAskDialog'
import { DropZone } from './components/overlay/DropZone/DropZone'
import { ReloadOverlay } from './components/overlay/ReloadOverlay/ReloadOverlay'
import { DeleteDialog } from './components/dialog/DeleteDialog/DeleteDialog'
import { MenuResultDialog } from './components/dialog/MenuResultDialog/MenuResultDialog'
import { OrphanDialog } from './components/dialog/OrphanDialog/OrphanDialog'
import { TagGoneDialog } from './components/dialog/TagGoneDialog/TagGoneDialog'
import { TagMergeDialog } from './components/dialog/TagMergeDialog/TagMergeDialog'
import { Toast } from './components/overlay/Toast/Toast'
import { Peek } from './components/overlay/Peek/Peek'
import { ItemMenu } from './components/overlay/ItemMenu/ItemMenu'
import { type Library, type Synced, hasTag, tagClash, withChanged } from './model/library'
import { FormatsProvider } from './plugins/formats'
import type { ScreenInfo } from './plugins/types'
import { HoverHostProvider } from './components/media/HoverPreview/HoverPreview'
import { asNewTab, inNewTab } from './shell/tabs/newTab'
import { TabPane } from './shell/tabs/TabPane'
import { PaneMenu } from './shell/split/PaneMenu'
import { PaneHead } from './components/nav/PaneHead/PaneHead'
import { liftTab } from './shell/tabs/liftTab'
import { paneWith, swappedIn } from './shell/split/spaces'
import { Stage } from './shell/split/Stage'
import { TabStrip } from './shell/tabs/TabStrip'
import { HostProvider } from './window/host'
import { Popout } from './window/Popout'
import { rememberBackground, watchPopouts } from './window/controls'
import { watchViewport } from './window/viewport'
import { schemes } from './model/colorScheme'
import { applyPrefs, paperOf, prefs, screenStart, setPrefs } from './model/prefs'
import { flush as flushWrites } from './model/persist'
import { createSelection } from './app/selection'
import { SelectionProvider } from './components/media/Selection/Selection'
import { ItemMenuProvider, ThumbMakingProvider, ThumbSeenProvider } from './components/media/Thumb/Thumb'
import { AppBar, BarToolsProvider } from './screens/AppBar'
import type { BarRequest } from './app/view'
import { ArchiveScreen } from './screens/Archive/ArchiveScreen'
import { EntryScreen } from './screens/Archive/EntryScreen'
import { AssetScreen } from './screens/Asset/AssetScreen'
import { EditionScreen } from './screens/Edition/EditionScreen'
import { GroupScreen } from './screens/Group/GroupScreen'
import { NoteScreen } from './screens/Note/NoteScreen'
import type { NoteEditorApi } from './editor/NoteEditor'
import { urlEmbedOf as urlEmbedFor } from './screens/Note/embed'
import { WebScreen } from './screens/Web/WebScreen'
import { hostOf } from './plugins/links'
import { ProjectScreen } from './screens/Project/ProjectScreen'
import { ProjectListScreen } from './screens/ProjectList/ProjectListScreen'
import { Band } from './shell/band/Band'
import { BandSlotsProvider } from './shell/band/PageBar'
import { SelectionBar } from './shell/selection/SelectionBar'
import { commonPlace, placeMenu } from './shell/selection/places'
import type { TagState } from './ui/TagPicker/TagPicker'
import { Frame, type SidebarSlot } from './shell/frame/Frame'
import { Sidebar, type SidebarEntry } from './shell/sidebar/Sidebar'
import { TagScreen } from './screens/Tag/TagScreen'
import { TagListScreen } from './screens/TagList/TagListScreen'
import { TidyScreen } from './screens/Tidy/TidyScreen'
import { createBackground } from './app/background'
import { createEdits } from './app/edits'
import { createNavigation, placeOfView } from './app/navigation'
import { createNotice, messageOf } from './app/notice'
import { type Services, ServicesProvider } from './app/services'
import { ActionsProvider, createActions } from './shell/actions'
import { OverlayHost, OverlayProvider, createOverlay } from './shell/overlay'
import { createPlugins, reload } from './app/plugins'
import { createLibraryState } from './app/state'
import { type Tab, type View, createViews, savedView } from './app/view'
import { pageOf } from './pages'
import { assetIndex, assetIndexOf } from './pages/asset/position'
import { LegacyProvider } from './pages/legacy'
import { type PageContext, PageProvider } from './shell/page'
import { MAIN_WIN, createWorkspace, splitSpace } from './app/workspace'

export interface AppProps {
  lib: Library
  backend: Backend
  pinnedProjects?: string[]
  pinnedTags?: string[]
  orphans?: Orphan[]
  location?: string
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
  const library = createLibraryState({
    lib: props.lib,
    screens: props.screens,
    pinnedProjects: props.pinnedProjects,
    pinnedTags: props.pinnedTags,
    backend,
    persist,
  })
  const { lib, setLib, screens, setScreens, pinnedProjects, setPinnedProjects, pinnedTags, setPinnedTags, saveState } =
    library
  const views = createViews({ lib, screens })
  const { labelOf, iconOf, viewOf } = views
  const startView = (): View => {
    const s = untrack(screens).find((x) => x.place && screenStart(x.plugin, x.id) === prefs().start)
    return s ? { s: 'screen', plugin: s.plugin, id: s.id } : { s: 'edition' }
  }
  const editors = new Map<number, NoteEditorApi>()
  const {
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
    paneMenu,
    setPaneMenu,
    openPaneMenu,
    openBeside,
    tabEntry,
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
  } = createWorkspace({ startView, labelOf, iconOf, notify, onTabGone: (id) => editors.delete(id) })
  createEffect(() => [prefs(), schemes()], showPrefs)
  onSettled(() => watchViewport(window))
  onSettled(() => watchPopouts())
  onSettled(() => {
    if (typeof matchMedia !== 'function') return undefined
    const mq = matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', showPrefs)
    return () => mq.removeEventListener('change', showPrefs)
  })
  const selection = createSelection((ids) => setDeleting(ids))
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
    persist,
    failLoad,
  })
  const {
    view,
    go,
    openGroup,
    openItem,
    siblingsOf,
    toSibling,
    peek,
    setPeek,
    peekUrl,
    setPeekUrl,
    openRef,
    openPage,
    openTidy,
    onGo,
    opened,
    forget,
    screenPlaces,
    goPlace,
  } = nav
  const edits = createEdits({
    backend,
    lib,
    setLib,
    pinnedProjects,
    setPinnedProjects,
    pinnedTags,
    setPinnedTags,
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
    editItem,
    recentTags,
    tagItem,
    setAliases,
    moveItem,
    moveItems,
    approveTags,
    undoTags,
    tagItems,
    renameItem,
    deleteItems,
    deleting,
    setDeleting,
    allTags,
    createProject,
    addNote,
    createNote,
    renameTag,
    merging,
    setMerging,
    requestRenameTag,
    saveTagCover,
    deleteTagCover,
    goneTags,
    nextGoneTag,
    saveProjectCover,
    renameProject,
    deleteProject,
    orphans,
    setOrphans,
    orphansHeld,
    setOrphansHeld,
    settleOrphan,
    togglePin,
    pinItems,
    toggleProjectPin,
    toggleTagPin,
  } = edits
  const background = createBackground({
    backend,
    lib,
    setLib,
    setPinnedProjects,
    setPinnedTags,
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
  const { suggestions, drag, importFiles, making, waves, seenThumbs, activities, flatSub, intoNote } = background
  const [barRequest, setBarRequest] = createSignal<BarRequest>()
  const plugins = createPlugins({
    backend,
    lib,
    setLib,
    screens,
    setScreens,
    setPinnedProjects,
    setPinnedTags,
    selection,
    go,
    openItem,
    suggestions,
    setBarRequest,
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
    pluginScreen,
    embedHost,
    embedOf,
    urlPreviewOf,
    noteSyntax,
    cardHost,
    plugged,
    reloading,
    reloadPlugins,
    answerReload,
    blockerOf,
    enablePlugin,
    viewHost,
    hoverHost,
    clashNotice,
  } = plugins
  const services: Services = { backend, library, views, nav, edits, notice, plugins, background }
  const webScreen = (url: string) => (
    <WebScreen
      url={url}
      browser={backend.browser}
      onOpenDefault={backend.openUrl && ((u) => void backend.openUrl?.(u).catch(failOpen))}
    />
  )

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

  // 開いているかは窓ごとに持ち、まだ開け閉めしていない窓は固定しているかに従う
  const [sidebars, setSidebars] = createSignal<ReadonlyMap<number, boolean>>(new Map())
  const sidebarOpen = (k: number) => sidebars().get(k) ?? prefs().sidebarPinned
  const setSidebarOpen = (k: number, open: boolean) => setSidebars((m) => new Map(m).set(k, open))
  const currentWin = () => winOf(spaceOf(currentTab()))
  const sidebarFor = (k: number, slot: SidebarSlot) => {
    const here = () => tabIn(k)?.stack().at(-1)
    const place = () => {
      const v = here()
      return v && placeOfView(v)
    }
    const places = (): SidebarEntry[] => {
      const pending = lib().pending().length
      return [
        { id: 'all', label: 'すべて', icon: 'grid', count: lib().items.length, current: place() === 'all' },
        ...(pending
          ? [{ id: 'tidy', label: '分類の確認', icon: 'tag' as const, count: pending, current: place() === 'tidy' }]
          : []),
        ...screenPlaces().map((s) => ({ id: s.place, label: s.label, icon: s.icon, current: place() === s.place })),
      ]
    }
    const projects = (): SidebarEntry[] => {
      const pinned = pinnedProjects().filter((name) => lib().projects.some((p) => p.name === name))
      const rest = lib()
        .projects.map((p) => p.name)
        .filter((name) => !pinned.includes(name))
      const v = here()
      return [...pinned, ...rest].map((name) => ({
        id: name,
        label: name,
        icon: 'project',
        count: lib().inProject(name).length,
        current: v?.s === 'project' && v.name === name,
      }))
    }
    const tags = (): SidebarEntry[] => {
      const v = here()
      return pinnedTags().map((tag) => ({
        id: tag,
        label: tag,
        icon: 'hash',
        count: lib().tagGroups().get(tag)?.length ?? 0,
        current: v?.s === 'tag' && v.tag === tag,
      }))
    }
    const then =
      <A extends unknown[]>(f: (...a: A) => void) =>
      (...a: A) => {
        slot.done()
        f(...a)
      }
    return (
      <Sidebar
        ref={slot.ref}
        class={slot.class}
        pinned={slot.pinned}
        library={props.location?.split(/[\\/]/).at(-1) ?? 'ライブラリ'}
        onLibrary={
          backend.libraries
            ? then(() => setBarRequest({ state: 'libraries' }))
            : chooseLibrary && then(() => void chooseLibrary())
        }
        places={places()}
        projects={projects()}
        tags={tags()}
        activities={activities()}
        onPlace={then(goPlace)}
        onProject={then((name: string) => go({ s: 'project', name }))}
        onCreateProject={then(createProject)}
        onTag={then((tag: string) => go({ s: 'tag', tag }))}
        onAllTags={then(() => onGo('tags'))}
        onSettings={then(() => setBarRequest({ state: 'settings' }))}
        onPlugins={then(() => setBarRequest({ state: 'plugins' }))}
        onPin={() => {
          const pin = !prefs().sidebarPinned
          setPrefs({ sidebarPinned: pin })
          setSidebarOpen(k, pin)
        }}
        onClose={slot.onClose}
      />
    )
  }
  // 前に開いていたタブを戻してから、変わるたびに書き出す
  const [tabsRead, setTabsRead] = createSignal(!backend.tabs)
  onSettled(
    () =>
      void backend
        .tabs?.()
        .then((s) => restoreTabs(s, viewOf), failLoad)
        .finally(() => setTabsRead(true)),
  )
  createEffect(
    () => ({ s: savedTabs(savedView), read: tabsRead() }),
    ({ s, read }) => {
      const save = backend.saveTabs
      if (read && save) persist(() => save(s))
    },
  )

  onSettled(() =>
    actions.add({
      page: false,
      active: () => true,
      list: () => [
        { id: 'tidy', label: '分類の確認を開く', icon: 'tag', keys: 'Ctrl U', run: () => onGo('tidy') },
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
          run: () => setSidebarOpen(currentWin(), !sidebarOpen(currentWin())),
        },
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
      .catch((e: unknown) => notify(`接続の許可に失敗しました：${messageOf(e)}`, 'error'))
  }

  const editUrl = (id: string, url: string) => editItem(id, { url: url || undefined }, { url })
  const synced = (r: Synced) => {
    const done = [r.item, r.copy].filter((it) => it !== undefined)
    if (done.length) setLib(withChanged(lib(), done, []))
    const name = r.item?.name ?? ''
    if (r.copy)
      notify(`「${name}」の本文が外部での変更と重なったため、外部の内容を「${r.copy.name}」として保存しました`, 'info')
    if (r.dropped)
      notify(
        `「${name}」の本文が編集中の内容と重なったため、プラグイン「${r.dropped}」による変更を破棄しました`,
        'info',
      )
  }
  const noteScreen = (noteId: string, tab?: Tab) => (
    <NoteScreen
      lib={lib()}
      noteId={noteId}
      headsOpen={tab ? undefined : false}
      onOpenRef={openRef}
      onOpenTag={(tag) => go({ s: 'tag', tag })}
      onTogglePin={togglePin}
      readBody={backend.noteBody}
      syncBody={backend.syncNote}
      onSynced={synced}
      search={backend.search}
      onError={fail}
      onLeave={(id) => void flushWrites().then(() => backend.noteLeft?.(id))}
      onRename={renameItem}
      onMove={moveItem}
      onAliases={setAliases}
      onUrl={editUrl}
      onTag={tagItem}
      recentTags={recentTags()}
      suggestTags={backend.tagDecisions?.suggestTags}
      onCreateNote={addNote}
      embedOf={embedOf}
      urlEmbedOf={(url, image) => urlEmbedFor(url, embedHost(), image)}
      urlPreviewOf={urlPreviewOf}
      syntax={noteSyntax()}
      onOpenPage={openPage}
      onImport={backend.importData && importFiles}
      editorRef={tab ? (api) => (api ? editors.set(tab.id, api) : editors.delete(tab.id)) : undefined}
    />
  )
  const assetScreen = (list: string[], index: number, onIndex?: (i: number) => void, at?: number) => (
    <AssetScreen
      lib={lib()}
      list={list}
      index={index}
      startAt={at}
      onIndex={onIndex}
      onOpenNote={(id) => openItem(id)}
      onOpenTag={(tag) => go({ s: 'tag', tag })}
      onTogglePin={togglePin}
      onMove={moveItem}
      onRename={renameItem}
      onTag={tagItem}
      recentTags={recentTags()}
      suggestTags={backend.tagDecisions?.suggestTags}
      onMemo={(id, memo) => editItem(id, { memo }, { memo })}
      onUrl={editUrl}
      host={viewHost}
      blocker={blockerOf}
      onEnablePlugin={enablePlugin}
      onOpenPlugins={(p) => setBarRequest({ state: 'plugins', plugin: p && { id: p.id, dev: p.dev } })}
      onReveal={backend.revealItem}
      onOpenDefault={backend.openItemDefault}
      onOpenArchive={(id) => openItem(id)}
    />
  )
  const archiveScreen = (v: View & { s: 'archive' }) => (
    <ArchiveScreen
      lib={lib()}
      id={v.id}
      name={v.name}
      path={v.path}
      actions={backend.archive}
      onOpenFolder={(path) => go({ ...v, path })}
      onOpenEntries={(items, index) => go({ s: 'entry', items, index })}
      onOpenArchive={(id, name) => go({ s: 'archive', id, name, path: '' })}
      onInfo={lib().byId.has(v.id) ? () => go({ s: 'asset', list: [v.id], index: 0 }) : undefined}
      onError={(m) => notify(m, 'error')}
    />
  )
  const entryScreen = (v: View & { s: 'entry' }) => (
    <EntryScreen
      lib={lib()}
      items={v.items}
      index={untrack(() => assetIndex(v))}
      onIndex={(i) => assetIndexOf(v)[1](i)}
      host={viewHost}
      actions={backend.archive}
      blocker={blockerOf}
      onEnablePlugin={enablePlugin}
      onOpenPlugins={(p) => setBarRequest({ state: 'plugins', plugin: p && { id: p.id, dev: p.dev } })}
      onOpenDefault={backend.openItemDefault}
      onError={(m) => notify(m, 'error')}
    />
  )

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
  const brokenNotice = () => {
    const [b, ...rest] = broken()
    if (!b) return undefined
    const more = rest.length ? `（ほか ${rest.length} 件のノートにもあります）` : ''
    return (
      <Toast
        level="warning"
        message={`「${b.note.name}」に、リンク切れが ${b.lost} 件あります${more}`}
        actionLabel="修正"
        onAction={() => {
          ignore(b.note.id)
          openItem(b.note.id)
        }}
        onClose={() => ignore(b.note.id)}
        closeLabel="無視"
      />
    )
  }

  const selectedItems = () => selection.ids().flatMap((id) => lib().byId.get(id) ?? [])
  const tagState = (tag: string): TagState => {
    const its = selectedItems()
    const n = its.filter((it) => it.tags.includes(tag)).length
    return n === 0 ? 'off' : n === its.length ? 'on' : 'mixed'
  }

  /**
   * タブの画面は 1 度だけ作り、出す窓の面に動かす。別のウィンドウに出しても作り直さないので、スクロールや入力の途中が残る。
   * For の中に置くと、For が並べ直すときに元の場所に戻されるので、For には何も返さない。
   */
  const pane = (t: Tab) => {
    const rect = () => {
      const s = spaceOf(t)
      return rectOfPane(s, s && paneWith(s, t.id)?.id)
    }
    const shown = () => {
      const s = spaceOf(t)
      const k = winOf(s)
      return !!s && paneWith(s, t.id)?.active === t.id && s === shownSpace(k) && (k === MAIN_WIN || popStages().has(k))
    }
    const host = createMemo(() => hostOfTab(t), { equals: (a, b) => a.doc === b.doc })
    const [meta, setMeta] = createSignal<HTMLElement>()
    const [tools, setTools] = createSignal<HTMLElement>()
    const page: PageContext = {
      tab: t,
      view: () => t.stack().at(-1) ?? { s: 'edition' },
      active: () => t === currentTab(),
      open: (v, o) => {
        const to = [...t.stack(), v]
        if (o?.newTab || inNewTab()) openTab(to)
        else t.setStack(to)
      },
      back: () => t.back(),
    }
    const el = children(() => (
      <TabPane
        active={t === currentTab()}
        shown={shown()}
        rect={rect()}
        host={host}
        onFocus={() => currentTab() !== t && setCurrentTab(t)}
        onContextMenu={(e) => openPaneMenu(t, e)}
        head={
          // 分割していないワークスペースではタイトルバーにだけ出し、タブが 1 つだけのペインでは出さない
          <Show when={splitSpace(spaceOf(t)) && (paneOf(t)?.tabs.length ?? 0) > 1 && paneOf(t)}>
            {(p) => <PaneHead {...paneStrip(p())} />}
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
              liftTab(e, tabEntry(t), {
                onAway: (at) => dragAway(t.id, at),
                onDropAway: (x, y) => dropTab(t.id, x, y),
              })
            }
          />
        }
      >
        <PageProvider value={page}>
          <BandSlotsProvider value={{ meta, tools }}>
            <BarToolsProvider value={tools}>{screenOf(t)}</BarToolsProvider>
          </BandSlotsProvider>
        </PageProvider>
        <Show when={t === currentTab() && selection.ids().length}>
          {(n) => (
            <SelectionBar
              count={n()}
              onMove={(anchor) =>
                overlay.setMenu({
                  req: {
                    label: '所属を変更',
                    anchor,
                    items: placeMenu(lib(), commonPlace(selectedItems()), (to) => moveItems(selection.ids(), to)),
                  },
                  host,
                })
              }
              tags={{
                tags: allTags(),
                recent: recentTags(),
                state: tagState,
                onToggle: (tag, on) => tagItems(selection.ids(), tag, on),
              }}
              onDelete={backend.deleteItem && (() => setDeleting(selection.ids()))}
              onClear={() => selection.clear()}
            />
          )}
        </Show>
      </TabPane>
    ))
    createEffect(
      () => ({ to: stageOfTab(t), nodes: el.toArray() }),
      ({ to, nodes }) => {
        for (const n of nodes) if (to && n instanceof Node && n.parentNode !== to) to.append(n)
      },
    )
    onCleanup(() => {
      for (const n of el.toArray()) if (n instanceof Element) n.remove()
    })
    return undefined
  }
  const popout = (k: number) => {
    const s = () => shownSpace(k)
    const p = popped().get(k)
    const title = () => {
      const f = tabIn(k)
      return f ? labelOf(f.stack().at(-1) ?? { s: 'edition' }) : 'Patchouli'
    }
    return (
      p && (
        <Popout
          win={p.win}
          frame={p.frame}
          title={title()}
          tabs={<TabStrip {...tabStrip(k)} />}
          sidebar={(slot) => sidebarFor(k, slot)}
          sidebarOpen={sidebarOpen(k)}
          pinned={prefs().sidebarPinned}
          onSidebar={(open) => setSidebarOpen(k, open)}
          onSearch={() => setBarRequest({ state: 'search' })}
          onStage={(el) =>
            setPopStages((m) => {
              const n = new Map(m)
              if (el) n.set(k, el)
              else n.delete(k)
              return n
            })
          }
          onFocus={() => {
            const f = tabIn(k)
            if (f && spaceOf(currentTab()) !== s()) setCurrentTab(f)
          }}
          onClosed={() => dropPopped(k)}
        >
          {paneLayers(s)}
        </Popout>
      )
    )
  }

  /** 引数のない種類は、同じ種類の段を重ねても page を作り直さない */
  const NO_ARGS = new Set<string>(['edition', 'all', 'plist', 'tlist'])
  const screenOf = (tab: Tab) => {
    const top = createMemo((): View => tab.stack().at(-1) ?? { s: 'edition' }, {
      equals: (a, b) => a === b || (a.s === b.s && NO_ARGS.has(a.s)),
    })
    return (
      <Show when={top()} keyed>
        {(v) => pageOf(v).render(v)}
      </Show>
    )
  }

  const legacyPage = (v: View, tab: Tab | undefined) => {
    switch (v.s) {
      case 'edition':
        return (
          <EditionScreen
            lib={lib()}
            location={props.location}
            pinnedProjects={pinnedProjects()}
            pinnedTags={pinnedTags()}
            onOpenItem={(id) => openItem(id)}
            onOpenProject={(name) => go({ s: 'project', name })}
            onOpenTag={(tag) => go({ s: 'tag', tag })}
            onTidy={openTidy}
          />
        )
      case 'project':
        return (
          <ProjectScreen
            lib={lib()}
            name={v.name}
            editing={v.editing}
            pinned={pinnedProjects().includes(v.name)}
            onTogglePin={togglePin}
            onToggleProjectPin={() => toggleProjectPin(v.name)}
            onSaveCover={(cover) => saveProjectCover(v.name, cover)}
            onRename={backend.renameProject && ((to) => renameProject(v.name, to))}
            onDelete={backend.deleteProject && (() => deleteProject(v.name))}
            onOpenItem={openItem}
            onOpenGroup={openGroup}
            cards={cardHost()}
          />
        )
      case 'group':
        return (
          <GroupScreen lib={lib()} id={v.id} onTogglePin={togglePin} onOpenItem={openItem} onOpenGroup={openGroup} />
        )
      case 'plist':
        return (
          <ProjectListScreen
            lib={lib()}
            pinned={pinnedProjects()}
            onOpenProject={(name) => go({ s: 'project', name })}
            onCreate={createProject}
          />
        )
      case 'tlist':
        return <TagListScreen lib={lib()} onOpenTag={(tag) => go({ s: 'tag', tag })} />
      case 'tag':
        return (
          <TagScreen
            lib={lib()}
            tag={v.tag}
            pinned={pinnedTags().includes(v.tag)}
            onOpenItem={openItem}
            onTogglePin={togglePin}
            onToggleTagPin={() => toggleTagPin(v.tag)}
            onRename={(to) => requestRenameTag(v.tag, to)}
            onSaveCover={(cover) => saveTagCover(v.tag, cover)}
          />
        )
      case 'note':
        return noteScreen(v.id, tab)
      case 'asset':
        return assetScreen(
          v.list,
          untrack(() => assetIndex(v)),
          (i) => assetIndexOf(v)[1](i),
          v.at,
        )
      case 'archive':
        return archiveScreen(v)
      case 'entry':
        return entryScreen(v)
      case 'web':
        return webScreen(v.url)
      case 'screen':
        return pluginScreen(v)
      case 'all':
        return undefined
    }
    return (
      <TidyScreen
        lib={lib()}
        currentId={v.id}
        recentTags={recentTags()}
        onOpenItem={(id) => openItem(id)}
        onApprove={(it, d) => approveTags(it.id, d)}
        onUndo={undoTags}
      />
    )
  }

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
                        tabs={<TabStrip {...tabStrip(MAIN_WIN)} />}
                        sidebar={(slot) => sidebarFor(MAIN_WIN, slot)}
                        sidebarOpen={sidebarOpen(MAIN_WIN)}
                        pinned={prefs().sidebarPinned}
                        onSidebar={(open) => setSidebarOpen(MAIN_WIN, open)}
                        onSearch={() => setBarRequest({ state: 'search' })}
                        toast={
                          <>
                            {brokenNotice()}
                            <Loading>{clashNotice()}</Loading>
                          </>
                        }
                      >
                        <Stage ref={setMainStage}>{paneLayers(mainSpace)}</Stage>
                        {/* プラグインを読み直したら、組み込み UI を描き直すため、いまの画面を作り直す */}
                        <LegacyProvider value={legacyPage}>
                          <For each={[plugged()]}>{() => <For each={tabs()}>{pane}</For>}</For>
                        </LegacyProvider>
                        <For each={[...popped().keys()]}>{popout}</For>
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
                                {(to) => (lib().byId.get(to)?.note ? noteScreen(to) : assetScreen([to], 0))}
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
                              {webScreen(url)}
                            </Peek>
                          )}
                        </Show>
                        <Show when={reloading()?.step !== 'load' || !reloading()?.quiet ? reloading() : undefined}>
                          {(r) => (
                            <ReloadOverlay
                              step={r().step}
                              work={r().work}
                              onWait={() => answerReload('wait')}
                              onStop={() =>
                                r().step === 'ask' ? answerReload('stop') : void backend.stopPluginWork?.()
                              }
                            />
                          )}
                        </Show>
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
                                    ? 'ドロップ後にフォルダごとの取り込み方法を選択できます'
                                    : flatSub()
                              }
                            />
                          )}
                        </Show>
                        <Show when={merging()}>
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
                        </Show>
                        <Show when={goneTags()[0]}>
                          {(t) => (
                            <TagGoneDialog
                              tag={t()}
                              onDelete={() => {
                                deleteTagCover(t())
                                nextGoneTag()
                              }}
                              onClose={nextGoneTag}
                            />
                          )}
                        </Show>
                        <Show when={!orphansHeld() && orphans().length > 0}>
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
                        </Show>
                        <Show when={asks()[0]} keyed>
                          {(a) => <RemoteAskDialog ask={a} onAnswer={(p) => answerAsk(a, p)} />}
                        </Show>
                        <Show when={deleting()} keyed>
                          {(ids) => {
                            const its = createMemo(() => ids.flatMap((id) => lib().byId.get(id) ?? []))
                            return (
                              <Show when={its().length}>
                                <DeleteDialog
                                  items={its()}
                                  onDelete={() => {
                                    deleteItems(its().map((it) => it.id))
                                    setDeleting(undefined)
                                  }}
                                  onClose={() => setDeleting(undefined)}
                                />
                              </Show>
                            )
                          }}
                        </Show>
                        <Show when={menuResult()} keyed>
                          {(r) => (
                            <MenuResultDialog
                              title={r.title}
                              rows={r.rows}
                              onCopy={(v) => void copy(v, 'コピーしました')}
                              onClose={() => setMenuResult(undefined)}
                            />
                          )}
                        </Show>
                        <Show when={menu()} keyed>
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
                                    pinned={ids().filter((id) => lib().pins.includes(id)).length}
                                    lib={lib()}
                                    tags={allTags()}
                                    recentTags={recentTags()}
                                    plugins={menuPlugins()}
                                    revealLabel={REVEAL_LABEL}
                                    onOpen={() => one() && openItem(one()!)}
                                    onOpenInTab={() => one() && asNewTab(() => openItem(one()!))}
                                    onOpenDefault={
                                      openDefault && (() => one() && void openDefault(one()!).catch(failOpen))
                                    }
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
                                    onPlugin={(plugin, entry) => void runPlugin(ids(), plugin, entry)}
                                    onDelete={backend.deleteItem && (() => setDeleting(ids()))}
                                    onClose={() => menu() === m && setMenu(undefined)}
                                  />
                                </HostProvider>
                              </Show>
                            )
                          }}
                        </Show>
                        <AppBar
                          lib={lib()}
                          search={backend.search}
                          onGo={onGo}
                          onOpenProject={(name) => go({ s: 'project', name })}
                          onOpenGroup={openGroup}
                          onOpenTag={(tag) => go({ s: 'tag', tag })}
                          onOpenItem={(id, at) => openItem(id, undefined, at)}
                          recent={opened()}
                          onCreate={createNote}
                          library={props.location}
                          onChooseLibrary={chooseLibrary}
                          libraries={backend.libraries}
                          tidy={backend.tidy}
                          developer={backend.developer}
                          appSettings={backend.appSettings}
                          startup={backend.startup}
                          remote={backend.remote}
                          exportFile={backend.exportFile}
                          autoTag={backend.autoTag}
                          contentSearch={backend.contentSearch}
                          onReopen={reload}
                          loadPlugins={() => backend.plugins()}
                          pluginActions={backend.pluginActions}
                          onPluginsChanged={reloadPlugins}
                          request={barRequest()}
                          onNewWindow={openNewWindow}
                          screens={screenPlaces()}
                        />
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
