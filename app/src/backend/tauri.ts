import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import {
  type ItemUrls,
  type StoredChanged,
  type CustomThumb,
  type StoredFolder,
  type StoredItem,
  type StoredLibrary,
  toChanged,
  toFolder,
  toItem,
  toOpened,
} from './stored'
import type { TextChange, Thumbnail } from '../model/library'
import type { Hit } from '../model/search'
import type { Fit, FormatInfo, ItemDetails, ItemView, Media } from '../model/format'
import { type Page, isSiteIcon } from '../model/link'
import { isFolderItem } from '../model/folder'
import type {
  ArchiveActions,
  ArchiveEntry,
  ArchiveThumb,
  AutoTag,
  AutoTagProgress,
  Backend,
  CacheUsage,
  Changed,
  ContentHit,
  AppSettings,
  Deleted,
  Detail,
  Dropped,
  FileDrag,
  FolderFile,
  InspectSection,
  ItemFilters,
  KnownLibrary,
  PluginWork,
  ThumbApplied,
  PageAt,
  RemoteAsk,
  RemoteStatus,
  Suggestions,
  Trashed,
} from './types'

type TauriItem = StoredItem & { file: string; thumb?: string; standardThumb?: string }

/** 開いているのが秘匿ライブラリか。秘匿ライブラリのファイルは暗号化してあるので、復号して返すプロトコルで読む。 */
let sealed = false
/** 開いているライブラリのフォルダ */
let root = ''

const fileSrc = (file: string) => convertFileSrc(file, sealed ? 'patchouli-file' : 'asset')

const customUrl = (file: string, c: CustomThumb) => `${fileSrc(file)}?v=${c.stamp}`

const urlsOf = (it: TauriItem): ItemUrls => {
  const thumb = it.thumb && (it.customThumb ? customUrl(it.thumb, it.customThumb) : fileSrc(it.thumb))
  return {
    src: it.note || isFolderItem(it.ext) ? undefined : fileSrc(it.file),
    thumb,
    jacket: it.customThumb?.jacket ? thumb : it.standardThumb && fileSrc(it.standardThumb),
  }
}

type TauriView = { kind: 'image' | 'video' | 'audio' | 'decoded' } | { kind: 'link'; url: string }

type TauriLibrary = StoredLibrary<TauriItem> & { secret: boolean }

/**
 * 起動の途中から届く知らせ。受け取る画面ができるまで溜めておき、できたら溜めた分から順に渡す。
 * コアは画面が待ち受ける（ライブラリを開く）まで知らせを溜めるので、待ち受けてから画面ができるまでのあいだをここで埋める。
 * 画面は部品を作る途中で待ち受け、受け取ると画面の状態を書き換える。溜めた分は待ち受けた計算を抜けてから渡し、渡し終えるまでに届いたものは後ろに並べる。
 */
function heldStream<T>() {
  const held: T[] = []
  const subs = new Set<(v: T) => void>()
  const deliver = (v: T) => {
    for (const cb of subs) cb(v)
  }
  const drain = () => {
    while (subs.size && held.length) for (const v of held.splice(0, 1)) deliver(v)
  }
  return {
    send: (v: T) => {
      if (subs.size && !held.length) deliver(v)
      else held.push(v)
    },
    on: (cb: (v: T) => void) => {
      subs.add(cb)
      if (held.length) queueMicrotask(drain)
      return () => void subs.delete(cb)
    },
  }
}

/** 見出しに載せられるよう、ASCII でない文字を \uXXXX にした JSON。 */
const asciiJson = (v: unknown) =>
  JSON.stringify(v).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

/** src-tauri/core/src/plugin/inspect.rs の Section と合わせる。 */
interface TauriInspection {
  plugin: string
  name: string
  rows: Detail[]
}

const at = (p: { x: number; y: number }) => ({ x: p.x / devicePixelRatio, y: p.y / devicePixelRatio })

const op = <T>(method: string, params: unknown) => invoke<T>('run_op', { method, params })

/** event で届く値を渡す。返す関数を呼んだら、外し終える前に届いたものも渡さない。 */
// T は event で届く値の型で、呼ぶ側が書く
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters
const listenLive = <T>(event: string, fn: (payload: T) => void) => {
  let live = true
  const off = listen<T>(event, (e) => {
    if (live) fn(e.payload)
  })
  return () => {
    live = false
    void off.then((f) => f())
  }
}

/** command で読んだいまの値を 1 回渡し、以降は event で届く値を渡す。読み終える前に event が届いたら、読んだ値は古いので渡さない。 */
const watched =
  <T>(command: string, event: string) =>
  (fn: (v: T) => void) => {
    let heard = false
    let live = true
    const off = listen<T>(event, (e) => {
      if (!live) return
      heard = true
      fn(e.payload)
    })
    void off
      .then(() => invoke<T>(command))
      .then(
        (v) => live && !heard && fn(v),
        (e: unknown) => console.warn(`${command} を読めない`, e),
      )
    return () => {
      live = false
      void off.then((f) => f())
    }
  }

/**
 * read で読んだいまの値を 1 回渡し、以降は on が知らせるたびに読み直して渡す。知らせには値を載せないものに使う。
 * 読み直すあいだに届いた知らせは、読み終えてから 1 回の読み直しにまとめる。
 */
const reread =
  <T>(read: () => Promise<T>, on: (load: () => void) => Promise<() => void>) =>
  (fn: (v: T) => void) => {
    let live = true
    let reading = false
    let again = false
    const load = () => {
      if (!live) return
      if (reading) {
        again = true
        return
      }
      reading = true
      read()
        .then(
          (v) => live && fn(v),
          (e: unknown) => console.warn('読み直せない', e),
        )
        .finally(() => {
          reading = false
          if (!again || !live) return
          again = false
          load()
        })
    }
    const off = on(load)
    void off.then(load)
    return () => {
      live = false
      void off.then((f) => f())
    }
  }

export function tauriBackend(): Backend {
  const thumbs = heldStream<[string, Thumbnail]>()
  const sendThumb = (id: string, t: Thumbnail) => thumbs.send([id, t])
  let listening: Promise<unknown> | undefined
  const listenThumbs = () =>
    (listening ??= Promise.all([
      listen<{
        id: string
        file: string
        width: number
        height: number
        wave: boolean
        custom?: CustomThumb
        standard?: string
      }>('thumbnail', (e) => {
        const p = e.payload
        const url = p.custom ? customUrl(p.file, p.custom) : fileSrc(p.file)
        sendThumb(p.id, {
          url,
          ratio: p.width / p.height,
          wave: p.wave,
          icon: !p.custom && isSiteIcon(p.width, p.height),
          ...(p.custom && {
            custom: true,
            jacket: p.custom.jacket ? url : p.standard && fileSrc(p.standard),
          }),
        })
      }),
      listen<{ id: string; fit: Fit; media?: Media }>('thumbnail-info', ({ payload: p }) => {
        sendThumb(p.id, { info: { fit: p.fit, ...(p.media && { media: p.media }) } })
      }),
      listen<string>('thumbnail-failed', (e) => sendThumb(e.payload, { failed: true })),
    ]))
  const changes = heldStream<Changed>()
  let listeningChanges: Promise<unknown> | undefined
  const listenChanges = () =>
    (listeningChanges ??= listen<StoredChanged<TauriItem>>('library-changed', (e) => {
      changes.send(toChanged(e.payload, new Date(), formats, urlsOf))
    }))
  // 外から開くよう頼まれた素材かノート。画面が前のタブを戻してから受け取る
  const opens = heldStream<string>()
  let listeningOpens: Promise<unknown> | undefined
  const listenOpens = () => (listeningOpens ??= listen<string>('remote-open', (e) => opens.send(e.payload)))
  let formats = new Map<string, FormatInfo>()
  // 前に開いていた画面が出した外のページは、読み直すと持ち主がいなくなる
  void invoke('browser_close_all').catch((e: unknown) => console.warn('外のページを閉じられない', e))

  // 落としたもののパスは画面に渡さず、取り込むときまでここで持つ
  let dropped: string[] = []

  const LINK_THUMB_MAX = 64
  const linkThumbs = new Map<string, Promise<Blob | undefined>>()

  let suggestions: Suggestions | undefined
  const suggestionSubs = new Set<(s: Suggestions) => void>()
  let listeningSuggestions: Promise<unknown> | undefined
  const listenSuggestions = () =>
    (listeningSuggestions ??= listen<Suggestions>('suggestions-changed', (e) => {
      suggestions = e.payload
      for (const cb of suggestionSubs) cb(e.payload)
    }))

  const openedOf = async (s: TauriLibrary) => {
    sealed = s.secret
    root = s.root
    formats = new Map(s.formats.map((f) => [f.ext, f]))
    return toOpened(s, new Date(), urlsOf)
  }
  let archiveJob = 0
  const archiveThumbs = new Map<number, (t: ArchiveThumb) => void>()
  let listeningArchive: Promise<unknown> | undefined
  interface ArchiveNews {
    job: number
    path: string
    file: string | null
    width: number
    height: number
    wave: boolean
    fit?: Fit
    media?: Media
  }
  const listenArchive = () =>
    (listeningArchive ??= listen<ArchiveNews>('archive-thumbnail', ({ payload: p }) =>
      archiveThumbs.get(p.job)?.(
        p.file
          ? {
              path: p.path,
              url: fileSrc(p.file),
              width: p.width,
              height: p.height,
              wave: p.wave,
              ...(p.fit && { fit: p.fit }),
              ...(p.media && { media: p.media }),
            }
          : { path: p.path, failed: true },
      ),
    ))
  const archiveWork = async <T>(signal: AbortSignal, run: (job: number) => Promise<T>) => {
    signal.throwIfAborted()
    const job = ++archiveJob
    const stop = () => void invoke('archive_stop', { job })
    signal.addEventListener('abort', stop, { once: true })
    try {
      return await run(job)
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
  const archive: ArchiveActions = {
    entries: (id, signal) => archiveWork(signal, (job) => invoke<ArchiveEntry[]>('archive_entries', { id, job })),
    extract: (id, path, signal) =>
      archiveWork(signal, async (job) => {
        const r = await invoke<{ id: string; file: string }>('archive_extract', { id, path, job })
        return { id: r.id, url: fileSrc(r.file) }
      }),
    thumbs: (id, paths, onThumb, signal) =>
      archiveWork(signal, async (job) => {
        await listenArchive()
        archiveThumbs.set(job, onThumb)
        try {
          await invoke('archive_thumbs', { id, paths, job })
        } finally {
          archiveThumbs.delete(job)
        }
      }),
    waveform: async (id, path) => {
      const wave = new Uint8Array(await invoke<ArrayBuffer>('archive_waveform', { id, path }))
      return wave.length ? wave : null
    },
    text: (id, path) => invoke<string>('archive_text', { id, path }),
  }

  return {
    archive,
    async open() {
      suggestions = undefined
      await Promise.all([listenThumbs(), listenChanges(), listenSuggestions(), listenOpens()])
      return openedOf(await invoke<TauriLibrary>('open_library'))
    },
    pluginWork: () => invoke<PluginWork>('plugin_work'),
    watchWork: watched<PluginWork>('plugin_work', 'work'),
    stopPluginWork: (part) => invoke('stop_plugin_work', { part: part ?? null }),
    openedItems: (ids) => void invoke('opened_items', { ids }),
    seenItems: (ids) => void invoke('seen_items', { ids }),
    async saveItem(id, patch) {
      const r = await invoke<{ item: TauriItem | null; external: boolean }>('save_item', { id, patch })
      if (r.external && r.item) return { external: true, item: toItem(r.item, new Date(), formats, urlsOf(r.item)) }
      return { external: false }
    },
    noteBody: (id) => invoke<string>('note_body', { id }),
    async syncNote(id, base, body) {
      const r = await invoke<{
        body: string
        changes: TextChange[]
        copy: TauriItem | null
        item: TauriItem | null
      }>('sync_note', { id, base, body })
      const item = (it: TauriItem | null) => (it ? toItem(it, new Date(), formats, urlsOf(it)) : undefined)
      return {
        body: r.body,
        changes: r.changes,
        copy: item(r.copy),
        item: item(r.item),
      }
    },
    search: (query, chips) => invoke<Hit[]>('search_items', { query, chips }),
    async moveItem(id, place) {
      const it = await invoke<TauriItem>('move_item', { id, place })
      return toItem(it, new Date(), formats, urlsOf(it))
    },
    async renameItem(id, name) {
      const it = await invoke<TauriItem>('rename_item', { id, name })
      return toItem(it, new Date(), formats, urlsOf(it))
    },
    deleteItems: (ids) => invoke<Deleted[]>('delete_items', { ids }),
    pickThumb: (id) => invoke<ThumbApplied | null>('pick_custom_thumb', { id }),
    pasteThumb: (id) => invoke<ThumbApplied>('paste_custom_thumb', { id }),
    clearThumb: (id) => invoke('clear_custom_thumb', { id }),
    saveState: (state) => invoke('save_state', { state }),
    tagHistory: () => invoke<string[]>('tag_history'),
    saveTagHistory: (tags) => invoke('save_tag_history', { tags }),
    openHistory: () => invoke<string[]>('open_history'),
    saveOpenHistory: (ids) => invoke('save_open_history', { ids }),
    saveTabs: (tabs) => invoke('save_tabs', { tabs }),
    async createNote(name, place) {
      const it = await invoke<TauriItem>('create_note', { name, place })
      return toItem(it, new Date(), formats, urlsOf(it))
    },
    async createFolder(name, place) {
      return toFolder(await invoke<StoredFolder>('create_folder', { name, place }), new Date())
    },
    renameFolder: (id, to) => invoke('rename_folder', { id, to }),
    deleteFolder: (id) => invoke('delete_folder', { id }),
    saveTagCover: (tag, cover) => invoke('save_tag_cover', { tag, cover }),
    renameTag: (from, to, keepFrom) => invoke('rename_tag', { from, to, keepFrom }),
    deleteTagCover: (tag) => invoke('delete_tag_cover', { tag }),
    relinkMeta: (meta, to) => invoke('relink_meta', { meta, to }),
    discardMeta: (meta) => invoke('discard_meta', { meta }),
    chooseLibrary: () => invoke<boolean>('choose_library'),
    libraries: {
      list: () => invoke<KnownLibrary[]>('libraries'),
      switch: (path) => invoke('switch_library', { path }),
      forget: (path) => invoke('forget_library', { path }),
      rename: async (name) => (await invoke<{ id: string; name: string }>('rename_library', { name })).name,
      createSecret: (name, password, remember) =>
        invoke<boolean>('create_secret_library', { name, password, remember }),
      locked: async () => (await invoke<string | null>('locked_library')) ?? undefined,
      unlock: (password, remember) => invoke('unlock_library', { password, remember }),
    },
    trash: {
      watch: reread(
        async () => {
          const today = new Date()
          return (await invoke<(Omit<Trashed, 'item' | 'at'> & { item: TauriItem; at: number })[]>('trash_list')).map(
            (t) => ({ ...t, item: toItem(t.item, today, formats, urlsOf(t.item)), at: new Date(t.at) }),
          )
        },
        (load) => listen('trash-changed', load),
      ),
      async restore(keys) {
        const today = new Date()
        return (await invoke<TauriItem[]>('restore_trashed', { keys })).map((it) =>
          toItem(it, today, formats, urlsOf(it)),
        )
      },
      purge: (keys) => invoke('purge_trashed', { keys: keys ?? null }),
    },
    tidy: {
      usage: () => invoke<CacheUsage>('cache_usage'),
      clear: (kind) => invoke('clear_cache', { kind }),
    },
    appSettings: {
      get: () => invoke<AppSettings>('app_settings'),
      set: (settings) => invoke('set_app_settings', { settings }),
      pickCommand: async (name) => (await invoke<string | null>('pick_command', { name })) ?? undefined,
    },
    startup: {
      get: async () => (await invoke<boolean | null>('startup_enabled')) ?? undefined,
      set: (on) => invoke('set_startup', { on }),
    },
    remote: {
      status: () => invoke<RemoteStatus>('remote_status'),
      setPath: (on) => invoke('set_remote_path', { on }),
      setLibrary: (id) => invoke('set_remote_library', { id: id ?? null }),
      installSkill: (dir) => invoke('install_skill', { dir }),
      removeSkill: (dir) => invoke('remove_skill', { dir }),
      pickSkillDir: async () => (await invoke<string | null>('pick_skill_dir')) ?? undefined,
      addExtension: (id) => invoke('add_extension', { id }),
      removeExtension: (id) => invoke('remove_extension', { id }),
      setClient: (key, allowed, permissions) => invoke('set_remote_client', { key, allowed, permissions }),
      forgetClient: (key) => invoke('forget_remote_client', { key }),
      asks: () => invoke<RemoteAsk[]>('remote_asks'),
      answer: (id, permissions) => invoke('answer_remote', { id, permissions: permissions ?? null }),
      onAsk: (cb) => listenLive<RemoteAsk>('remote-ask', cb),
      onAskClosed: (cb) => listenLive<number>('remote-ask-closed', cb),
      onOpen: opens.on,
    },
    contentSearch: {
      prepare: () => invoke('prepare_content_search'),
      search: (query) => invoke<ContentHit[]>('search_content', { query }),
      near: (id) => invoke<ContentHit[]>('near_items', { id }),
    },
    tagDecisions: {
      record: (item, chosen, rejected) => invoke('record_tags', { item, chosen, rejected }),
      undo: (item) => invoke('undo_tags', { item }),
      suggestTags: (id) => invoke<string[]>('suggest_tags', { id }),
      onSuggestions(cb) {
        suggestionSubs.add(cb)
        if (suggestions) cb(suggestions)
        return () => void suggestionSubs.delete(cb)
      },
    },
    autoTag: {
      get: () => invoke<AutoTag>('auto_tag'),
      set: (on) => invoke('set_auto_tag', { on }),
      cancelDownload: () => invoke('cancel_auto_tag_download'),
      setSuggest: (mode) => invoke('set_tag_suggest', { mode }),
      setSearch: (on) => invoke('set_content_search', { on }),
      onProgress: (cb) => listenLive<AutoTagProgress>('auto-tag-progress', cb),
    },
    onFileDrag(cb) {
      let live = true
      const send = (e: FileDrag) => {
        if (live) cb(e)
      }
      let turn = 0
      let inspecting: Promise<Dropped> | undefined
      const off = getCurrentWebview().onDragDropEvent(async (e) => {
        if (!live) return
        const p = e.payload
        if (p.type === 'enter') {
          const mine = ++turn
          dropped = p.paths
          inspecting = invoke<Dropped>('inspect_drop', { paths: p.paths })
          const info = await inspecting
          if (live && mine === turn) send({ type: 'enter', dropped: info })
        } else if (p.type === 'over') send({ type: 'over', ...at(p.position) })
        else if (p.type === 'drop') {
          turn++
          dropped = p.paths
          const info = await (inspecting ?? invoke<Dropped>('inspect_drop', { paths: p.paths }))
          inspecting = undefined
          send({ type: 'drop', ...at(p.position), dropped: info })
        } else {
          turn++
          inspecting = undefined
          send({ type: 'leave' })
        }
      })
      return () => {
        live = false
        void off.then((f) => f())
      }
    },
    async importDropped(place) {
      const r = await invoke<{ items: TauriItem[]; folders: StoredFolder[]; skipped: number; failed: string[] }>(
        'import_files',
        { paths: dropped, place },
      )
      const now = new Date()
      return {
        items: r.items.map((it) => toItem(it, now, formats, urlsOf(it))),
        folders: r.folders.map((f) => toFolder(f, now)),
        skipped: r.skipped,
        failed: r.failed,
      }
    },
    async importData(file, place) {
      const it = await invoke<TauriItem>('import_data', await file.arrayBuffer(), {
        headers: { meta: asciiJson([file.name, place]) },
      })
      return toItem(it, new Date(), formats, urlsOf(it))
    },
    onThumbnail: (cb) => thumbs.on(([id, t]) => cb(id, t)),
    onChanged: changes.on,
    folders: {
      createItem: async (type, name, place) =>
        (await op<{ id: string }>('items.create', { kind: type, name, folder: place.folder ?? undefined })).id,
    },
    async folderInside(id) {
      const { files } = await op<{ files: FolderFile[] }>('items.files', { id })
      // 秘匿ライブラリのファイルのパスは取れないので、画像は出さない
      const dir = sealed ? undefined : await invoke<string>('item_path', { id })
      if (!dir) return { files }
      const sep = root.includes('\\') ? '\\' : '/'
      return { files, url: (path, stamp) => `${fileSrc([dir, ...path.split('/')].join(sep))}?v=${stamp}` }
    },
    async itemView(id) {
      const viewOf = async (v: TauriView | null): Promise<ItemView | null> => {
        if (!v) return null
        if (v.kind === 'link') return { kind: 'link', url: v.url }
        if (v.kind !== 'decoded') return { kind: v.kind }
        const png = await invoke<ArrayBuffer>('item_decoded', { id })
        return { kind: 'image', url: URL.createObjectURL(new Blob([png], { type: 'image/png' })) }
      }
      return viewOf(await invoke<TauriView | null>('item_view', { id }))
    },
    itemDetails: (id) => invoke<ItemDetails>('item_details', { id }),
    onDetails: (fn) => listenLive<{ id: string; rows: ItemDetails['rows'] }>('item-details', (p) => fn(p.id, p.rows)),
    async itemInspections(id) {
      const got = await invoke<TauriInspection[]>('item_inspections', { id })
      return got.map(({ name, ...s }): InspectSection => ({ ...s, label: name }))
    },
    // すべての値を読み終えるまでに届いた知らせは、読んだ値に重ねるために取っておく
    watchFilters(fn) {
      let live = true
      let held: ItemFilters[] | undefined = []
      const off = listen<ItemFilters>('item-filters', ({ payload }) => {
        if (!live) return
        if (held) held.push(payload)
        else fn(payload, false)
      })
      void off
        .then(() => invoke<ItemFilters>('item_filters'))
        .then(
          (all) => {
            if (!live) return
            const later = held ?? []
            held = undefined
            fn(all, true)
            for (const v of later) fn(v, false)
          },
          (e: unknown) => console.warn('item_filters を読めない', e),
        )
      return () => {
        live = false
        void off.then((f) => f())
      }
    },
    // 秘匿ライブラリでは、ファイルの場所を外に出さない
    get revealItem() {
      return sealed ? undefined : (id: string) => invoke<void>('reveal_item', { id })
    },
    get sealed() {
      return sealed
    },
    openItemDefault: (id) => invoke('open_item_default', { id }),
    exportFile: async (name, data) =>
      (await invoke<string | null>('export_data', new TextEncoder().encode(data), {
        headers: { name: asciiJson(name) },
      })) ?? undefined,
    exportItems: async (ids) => (await invoke<string | null>('export_items', { ids })) ?? undefined,
    get itemPath() {
      return sealed ? undefined : (id: string) => invoke<string>('item_path', { id })
    },
    async waveform(id) {
      const wave = new Uint8Array(await invoke<ArrayBuffer>('waveform', { id }))
      return wave.length > 0 ? wave : null
    },
    linkPage: (url) => invoke<Page>('link_page', { url }),
    linkThumb(url) {
      let t = linkThumbs.get(url)
      if (t) {
        linkThumbs.delete(url)
        linkThumbs.set(url, t)
      } else {
        t = invoke<ArrayBuffer>('link_thumbnail', { url }).then((png) =>
          png.byteLength ? new Blob([png], { type: 'image/png' }) : undefined,
        )
        linkThumbs.set(url, t)
        if (linkThumbs.size > LINK_THUMB_MAX) {
          const oldest = linkThumbs.keys().next().value
          if (oldest !== undefined) linkThumbs.delete(oldest)
        }
        t.catch(() => {
          if (linkThumbs.get(url) === t) linkThumbs.delete(url)
        })
      }
      return t.then((b) => b && URL.createObjectURL(b))
    },
    openUrl: (url) => invoke('open_url', { url }),
    browser: {
      show: (key, url, bounds) => invoke('browser_show', { key, url, bounds }),
      go: (key, to) => invoke('browser_go', { key, to }),
      layer: (layers) => invoke('browser_layer', { layers }),
      pointer: () => invoke('browser_pointer'),
      shade: (key, color) => invoke('browser_shade', { key, color }),
      onFocus: (fn) => listenLive<string>('browser-focus', fn),
      hide: (key) => invoke('browser_hide', { key }),
      close: (key) => invoke('browser_close', { key }),
      onMoved: (fn) => listenLive<PageAt & { key: string }>('browser-url', ({ key, ...page }) => fn(key, page)),
      onPopup: (fn) => listenLive<{ key: string; url: string }>('browser-popup', (p) => fn(p.key, p.url)),
      onAudio: (fn) => listenLive<{ key: string; playing: boolean }>('browser-audio', (p) => fn(p.key, p.playing)),
    },
  }
}
