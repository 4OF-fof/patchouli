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
import type {
  CodeInfo,
  Fit,
  FormatInfo,
  ItemDetails,
  ItemView,
  LinkInfo,
  Media,
  MenuGroup,
  MenuOutput,
  NotesInfo,
  Part,
  PluginReport,
  PluginSource,
  ScreenInfo,
  ScriptInfo,
  SettingValue,
  SlashInfo,
  UiRef,
} from '../plugins/types'
import type {
  CallOptions,
  Caller,
  Detail,
  FetchInit,
  Fetched,
  LinkApi,
  ModelsState,
  OwnApi,
  PageApi,
} from '../../plugins/sdk'
import { type OpCall, opsOf, ownedOps } from '../plugins/ops'
import { type Page, handlerOf, isSiteIcon } from '../plugins/links'
import { type UiApi, type UiItem, type UiModule, loadUi, onScriptError, setScriptStamps } from '../plugins/ui'
import { type IconSet, onMissingIcon, pluginIcon, setPluginIcons } from '../plugins/icons'
import { isFolderItem, splitType } from '../model/folder'
import type { IconRef } from '@patchouli/ui'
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
  Developer,
  Dropped,
  FileDrag,
  HookFailed,
  InspectSection,
  ItemFilters,
  JobActions,
  JobFailed,
  JobStatus,
  KnownLibrary,
  PluginLogActions,
  MenuResult,
  PluginWork,
  ThumbApplied,
  PageAt,
  RemoteAsk,
  RemoteStatus,
  Suggestions,
  Trashed,
  UnusedPlugin,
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

/** then は、スクリプトが mount を書き出していないときに出すもの。 */
type TauriView =
  | { kind: 'image' | 'video' | 'audio' | 'decoded' }
  | { kind: 'ui'; plugin: string; module: string; then?: TauriView }
  | { kind: 'link'; url: string }

/** コードブロックの言語ごとに描くもの。src-tauri/core/src/plugin/mod.rs の CodeInfo と合わせる。 */
interface TauriCode {
  lang: string
  plugin: string
  wasm: boolean
  module?: string
}

type TauriLibrary = StoredLibrary<TauriItem> & {
  secret: boolean
  links: LinkInfo[]
  scripts: ScriptInfo[]
  icons: IconSet[]
  notes: { code: TauriCode[] }
}

const pluginUrl = (plugin: string, path: string) =>
  convertFileSrc('', 'plugin') + [plugin, ...path.split('/')].map(encodeURIComponent).join('/')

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

/** フォルダの種類の表示。スクリプトの kinds から読む。assets は拡張フォルダの種類。 */
interface Kind extends UiRef {
  label: string
  icon: IconRef
  assets: boolean
}

/** スクリプトの書き出しから読む、画面・カード・/ メニューの項目。読めないスクリプトは飛ばす。 */
async function fromScripts(scripts: ScriptInfo[]) {
  const mods = new Map<string, UiModule>()
  await Promise.all(
    scripts.map(async (s) => {
      try {
        mods.set(s.plugin, await loadUi(pluginUrl(s.plugin, s.module)))
      } catch (e) {
        console.warn(`スクリプトを読めない: ${s.name}`, e)
      }
    }),
  )
  const modOf = (s: ScriptInfo, t: ScriptInfo['types'][number]) =>
    s.types.includes(t) ? mods.get(s.plugin) : undefined
  const screens = scripts.flatMap((s): ScreenInfo[] =>
    Object.entries(mods.get(s.plugin)?.screens ?? {}).map(([id, d]): ScreenInfo => {
      const base = { id, label: d.label, icon: pluginIcon(s.plugin, d.icon), plugin: s.plugin, module: s.module }
      if (typeof d.folder === 'string' && d.folder)
        return { ...base, app: false, tab: false, folder: `${s.plugin}/${d.folder}` }
      return {
        ...base,
        app: d.app ?? true,
        tab: d.tab ?? true,
        ...(typeof d.folderMenu === 'string' && d.folderMenu && { folderMenu: d.folderMenu }),
      }
    }),
  )
  // フォルダの素材と拡張フォルダの種類の表示名とアイコン。kinds に書いた順で、書いていない種類は後ろに種類の名前で並べる
  const kinds = new Map(
    scripts.flatMap((s) => {
      const mod = modOf(s, 'item') ?? modOf(s, 'folder')
      if (!mod) return []
      const folders = new Set(s.folders ?? [])
      const handles = new Set([...(s.items ?? []), ...folders])
      const named = Object.keys(mod.kinds ?? {}).filter((k) => handles.has(k))
      return [...new Set([...named, ...handles])].map((k): [string, Kind] => {
        const d = mod.kinds?.[k]
        return [
          `${s.plugin}/${k}`,
          {
            label: d?.label ?? k,
            icon: pluginIcon(s.plugin, d?.icon),
            assets: folders.has(k),
            plugin: s.plugin,
            module: s.module,
          },
        ]
      })
    }),
  )
  const slash = scripts.flatMap((s): SlashInfo[] =>
    (modOf(s, 'note')?.slash ?? []).map((i) => ({
      plugin: s.plugin,
      label: i.label,
      icon: pluginIcon(s.plugin, i.icon),
      keys: i.keys ?? '',
      insert: i.insert,
    })),
  )
  /** スクリプトがその言語の code を書き出していればスクリプトが、なければ WASM が描く。 */
  const codeOf = (c: TauriCode): CodeInfo[] => {
    if (c.module && mods.get(c.plugin)?.code?.[c.lang])
      return [{ lang: c.lang, plugin: c.plugin, by: 'script', module: c.module }]
    return c.wasm ? [{ lang: c.lang, plugin: c.plugin, by: 'wasm' }] : []
  }
  /** links のスクリプトが書き出しているもの。 */
  const linkOf = (l: LinkInfo): ShownLink => {
    const fns = mods.get(l.plugin)?.links ?? {}
    return { ...l, parts: LINK_PARTS.flatMap(([p, fn]) => (typeof Reflect.get(fns, fn) === 'function' ? [p] : [])) }
  }
  const inspects = new Map(
    scripts.flatMap((s): [string, ShownInspect][] => {
      const i = modOf(s, 'item')?.inspect
      return i ? [[s.plugin, { label: i.label, ui: { plugin: s.plugin, module: s.module } }]] : []
    }),
  )
  /** 一覧のカードの画像を描く thumb を書き出しているプラグイン。ファイルとフォルダの素材で使う。 */
  const thumbs = new Set(scripts.flatMap((s) => (typeof modOf(s, 'item')?.thumb === 'function' ? [s.plugin] : [])))
  return { screens, kinds, slash, codeOf, linkOf, inspects, thumbs }
}

/** スクリプトが inspect を書き出しているプラグインの、節の見出しと描くもの。 */
interface ShownInspect {
  label?: string
  ui: UiRef
}

/** src-tauri/core/src/plugin/inspect.rs の Section と合わせる。 */
interface TauriInspection {
  plugin: string
  name: string
  rows: Detail[]
  data?: string
}

/** 受け持つものと、links の書き出しの名前。 */
const LINK_PARTS: readonly [Part, string][] = [
  ['view', 'mount'],
  ['hover', 'hover'],
  ['embed', 'embed'],
]

/** URL のホスト名ごとに受け持つプラグインと、そのスクリプトが書き出しているもの。 */
type ShownLink = LinkInfo & { parts: Part[] }

const at = (p: { x: number; y: number }) => ({ x: p.x / devicePixelRatio, y: p.y / devicePixelRatio })

/** 素材の画面のスクリプトから WASM の call を呼ぶ。plugin は依存先を呼ぶときのプラグイン。 */
const callerOf = <M extends object>(item: UiItem, plugin?: string): Caller<M> => ({
  call: async (method: string, ...args: unknown[]) => {
    const r = await invoke<string>('plugin_call', {
      id: item.id,
      plugin,
      method,
      args: JSON.stringify(args[0] ?? null),
    })
    return r === '' ? undefined : JSON.parse(r)
  },
})

/** 頭の 4 バイトが見出しの JSON の長さで、JSON、中身と続く形。src-tauri/core/src/framed.rs と合わせる。 */
const framed = (head: unknown, body: Uint8Array) => {
  const json = new TextEncoder().encode(JSON.stringify(head))
  const out = new Uint8Array(4 + json.length + body.length)
  new DataView(out.buffer).setUint32(0, json.length, true)
  out.set(json, 4)
  out.set(body, 4 + json.length)
  return out
}

/** src-tauri/core/src/plugin/api/call.rs の plugin_fetch と合わせる。 */
const fetchVia = async (plugin: string, url: string, init: FetchInit = {}): Promise<Fetched> => {
  const sent = typeof init.body === 'string' ? new TextEncoder().encode(init.body) : (init.body ?? new Uint8Array())
  const ask = {
    plugin,
    url,
    method: init.method ?? 'GET',
    headers: Object.entries(init.headers ?? {}),
    timeout: init.timeout,
  }
  const b = new Uint8Array(await invoke<ArrayBuffer>('plugin_fetch', framed(ask, sent)))
  const n = new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true)
  const head: { status: number; url: string; type?: string; headers: Record<string, string> } = JSON.parse(
    new TextDecoder().decode(b.subarray(4, 4 + n)),
  )
  return { ...head, body: b.slice(4 + n) }
}

const op: OpCall = (method, params) => invoke('run_op', { method, params })
const ops = opsOf(op)

const setSetting = (plugin: string, key: string, value: SettingValue) =>
  invoke<void>('set_plugin_setting', { id: plugin, key, value })

const unlistenOf = (off: Promise<() => void>) => () => void off.then((f) => f())

/** command で読んだいまの値を 1 回渡し、以降は event で届く値を渡す。読み終える前に event が届いたら、読んだ値は古いので渡さない。 */
const watched =
  <T>(command: string, event: string) =>
  (fn: (v: T) => void) => {
    let heard = false
    let live = true
    const off = listen<T>(event, (e) => {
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

const jobs: JobActions = {
  list: () => invoke<JobStatus[]>('jobs'),
  stop: (id) => invoke('stop_job', { id }),
  onChange: (fn) => unlistenOf(listen<JobStatus[]>('plugin-jobs', (e) => fn(e.payload))),
  watch: watched<JobStatus[]>('jobs', 'plugin-jobs'),
  onFailed: (fn) => unlistenOf(listen<JobFailed>('job-failed', (e) => fn(e.payload))),
}

const pluginLogs: PluginLogActions = {
  list: (plugin) => invoke('plugin_logs', { plugin }),
  clear: (plugin) => invoke('clear_plugin_logs', { plugin }),
  onAdded: (fn) => unlistenOf(listen<string[]>('plugin-logs', (e) => fn(e.payload))),
}

/** pluginUrl で作った URL のプラグインの ID。 */
const pluginOfUrl = (url: string) => {
  const base = convertFileSrc('', 'plugin')
  if (!url.startsWith(base)) return undefined
  const id = url.slice(base.length).split(/[/?]/)[0]
  return id ? decodeURIComponent(id) : undefined
}

const pageApi = (plugin: string): Pick<PageApi, 'call' | 'jobs' | 'models'> => {
  const mine = (all: JobStatus[]) => all.filter((j) => j.plugin === plugin)
  return {
    call: async (method: string, args?: unknown, opts?: CallOptions) => {
      const r = await invoke<string>('page_call', {
        plugin,
        method,
        args: JSON.stringify(args ?? null),
        items: opts?.items ?? [],
        place: opts?.place ?? null,
      })
      return r === '' ? undefined : JSON.parse(r)
    },
    jobs: {
      start: (name, args, place, opts) =>
        invoke<number>('start_job', {
          plugin,
          name,
          args: JSON.stringify(args ?? null),
          place: place ?? {},
          opts: { lane: opts?.lane ?? null, items: opts?.items ?? [], priority: opts?.priority ?? 'normal' },
        }),
      stop: (id) => jobs.stop(id),
      list: async () => mine(await jobs.list()),
      onChange: (fn) => jobs.onChange((all) => fn(mine(all))),
    },
    models: {
      state: () => invoke<ModelsState>('plugin_models', { plugin }),
      download: () => invoke<void>('download_plugin_models', { plugin }),
      cancel: () => invoke<void>('cancel_plugin_models', { plugin }),
      onChange: (fn) =>
        unlistenOf(
          listen<ModelsState & { plugin: string }>('plugin-models', (e) => {
            if (e.payload.plugin === plugin) fn(e.payload)
          }),
        ),
    },
  }
}

export function tauriBackend(): Backend {
  onScriptError((url, e) => {
    const plugin = pluginOfUrl(url)
    const text = e instanceof Error ? (e.stack ?? e.message) : String(e)
    if (plugin) invoke('plugin_log', { plugin, text: `スクリプト：${text}` }).catch(() => {})
  })
  onMissingIcon((plugin, text) => void invoke('plugin_log', { plugin, text }).catch(() => {}))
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
  let links = new Map<string, ShownLink>()
  let notes: NotesInfo = { code: [], slash: [] }
  let inspects = new Map<string, ShownInspect>()
  // 前に開いていた画面が出した外のページは、読み直すと持ち主がいなくなる
  void invoke('browser_close_all').catch((e: unknown) => console.warn('外のページを閉じられない', e))

  // 落としたもののパスは画面に渡さず、取り込むときまでここで持つ
  let dropped: string[] = []

  const ownApi = (plugin: string): OwnApi => {
    const settings = () => invoke<Record<string, SettingValue>>('plugin_settings', { plugin })
    const getData = async (key: string) => (await invoke<string | null>('plugin_data', { plugin, key })) ?? undefined
    return {
      ...ownedOps(ops, plugin),
      settings,
      watchSettings: reread(settings, (load) =>
        listen<string[]>('plugin-settings', (e) => e.payload.includes(plugin) && load()),
      ),
      setSetting: (key, value) => setSetting(plugin, key, value),
      getData,
      watchData: (key, fn) =>
        reread(
          () => getData(key),
          (load) => listen<Record<string, string[]>>('plugin-data', (e) => e.payload[plugin]?.includes(key) && load()),
        )(fn),
      setData: (key, value) => invoke('set_plugin_data', { plugin, key, value: value ?? null }),
      // 描いた画面の音と見えているかは、置いたタブのものに PluginView が差し替える
      setPlaying: () => {},
      shown: () => true,
      onShownChange: () => () => {},
    }
  }

  const uiApi = (item: UiItem, plugin: string): UiApi => ({
    item,
    read: async (offset, length) =>
      new Uint8Array(await invoke<ArrayBuffer>('plugin_read', { id: item.id, offset, length })),
    ...callerOf(item),
    plugin: (dep) => callerOf(item, dep),
    ...ownApi(plugin),
  })

  const linkApi = (url: string, plugin: string): LinkApi => ({
    url,
    fetch: (u, init) => fetchVia(plugin, u, init),
    ...ownApi(plugin),
  })

  const linkThumbs = new Map<string, Promise<Blob | undefined>>()

  interface MenuDone {
    output: MenuOutput | null
    copy: string | null
    items: TauriItem[]
    saved?: string
    failed: string[]
  }

  const menuResultOf = (d: MenuDone): MenuResult => {
    const now = new Date()
    return {
      output: d.output ?? undefined,
      copy: d.copy ?? undefined,
      items: d.items.map((it) => toItem(it, now, formats, urlsOf(it))),
      saved: d.saved,
      failed: d.failed,
    }
  }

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
    setPluginIcons(s.icons)
    setScriptStamps(new Map(s.scripts.map((x) => [pluginUrl(x.plugin, x.module), x.stamp])))
    const from = await fromScripts(s.scripts)
    // フォルダの種類は kinds に書いた順に並べ、拡張フォルダの種類も種類の表示と詳細表示のために入れる
    const rank = new Map([...from.kinds.keys()].map((k, i) => [k, i]))
    const rankOf = (ext: string) => rank.get(ext) ?? rank.size
    const folders = [...from.kinds].flatMap(([ext, k]): FormatInfo[] =>
      k.assets
        ? [
            {
              ext,
              plugin: k.plugin,
              name: k.label,
              icon: k.icon,
              thumbnail: false,
              module: k.module,
              assets: true,
            },
          ]
        : [],
    )
    formats = new Map(
      [...s.formats, ...folders]
        .toSorted((a, b) => rankOf(a.ext) - rankOf(b.ext))
        .map((f) => {
          if (f.assets) return [f.ext, f]
          const drawn = !!f.plugin && !!f.module && from.thumbs.has(f.plugin)
          const g = drawn ? { ...f, scriptThumb: true } : f
          if (!isFolderItem(f.ext)) return [f.ext, g]
          const k = from.kinds.get(f.ext)
          return [f.ext, { ...g, name: k?.label ?? splitType(f.ext).kind, ...(k && { icon: k.icon }) }]
        }),
    )
    links = new Map(s.links.map((l) => [l.host, from.linkOf(l)]))
    notes = { code: s.notes.code.flatMap(from.codeOf), slash: from.slash }
    inspects = from.inspects
    return { ...toOpened({ ...s, formats: [...formats.values()] }, new Date(), urlsOf), screens: from.screens }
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
    onHookFailed: (fn) => unlistenOf(listen<HookFailed>('hook-failed', (e) => fn(e.payload))),
    jobs,
    pluginLogs,
    async stopPluginWork(part) {
      if (part === 'hook') return invoke('stop_hooks')
      await invoke('stop_plugin_work', { part: part ?? null })
    },
    openedItems: (ids) => void invoke('opened_items', { ids }),
    seenItems: (ids) => void invoke('seen_items', { ids }),
    async reloadPlugins(wait) {
      return openedOf(await invoke<TauriLibrary>('reload_plugins', { wait }))
    },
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
        dropped: string | null
        item: TauriItem | null
      }>('sync_note', { id, base, body })
      const item = (it: TauriItem | null) => (it ? toItem(it, new Date(), formats, urlsOf(it)) : undefined)
      return {
        body: r.body,
        changes: r.changes,
        copy: item(r.copy),
        dropped: r.dropped ?? undefined,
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
    noteLeft: (id) => invoke('note_left', { id }),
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
      unusedPlugins: () => invoke<UnusedPlugin[]>('unused_plugins'),
      removeUnusedPlugins: () => invoke('remove_unused_plugins'),
    },
    developer: {
      get: () => invoke<Developer>('developer'),
      set: (developer) => invoke('set_developer', { developer }),
      pick: async (kind) => (await invoke<string | null>('pick_dev_path', { repo: kind === 'repo' })) ?? undefined,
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
      onAsk(cb) {
        const off = listen<RemoteAsk>('remote-ask', (e) => cb(e.payload))
        return () => void off.then((f) => f())
      },
      onAskClosed(cb) {
        const off = listen<number>('remote-ask-closed', (e) => cb(e.payload))
        return () => void off.then((f) => f())
      },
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
      onProgress(cb) {
        const off = listen<AutoTagProgress>('auto-tag-progress', (e) => cb(e.payload))
        return () => void off.then((f) => f())
      },
    },
    onFileDrag(cb) {
      const send = (e: FileDrag) => cb(e)
      let turn = 0
      let inspecting: Promise<Dropped> | undefined
      const off = getCurrentWebview().onDragDropEvent(async (e) => {
        const p = e.payload
        if (p.type === 'enter') {
          const mine = ++turn
          dropped = p.paths
          inspecting = invoke<Dropped>('inspect_drop', { paths: p.paths })
          const info = await inspecting
          if (mine === turn) send({ type: 'enter', dropped: info })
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
      return () => void off.then((f) => f())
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
      create: (type, name, place) => ops.folders.create({ type, name, folder: place.folder ?? undefined }),
      createItem: async (type, name, place) =>
        (await ops.items.create({ type, name, folder: place.folder ?? undefined })).id,
    },
    async folderInside(id) {
      const { files } = await ops.items.files({ id })
      // 秘匿ライブラリのファイルのパスは取れないので、画像は出さない
      const dir = sealed ? undefined : await invoke<string>('item_path', { id })
      if (!dir) return { files }
      const sep = root.includes('\\') ? '\\' : '/'
      return { files, url: (path, stamp) => `${fileSrc([dir, ...path.split('/')].join(sep))}?v=${stamp}` }
    },
    plugins: async () => {
      const r = await invoke<PluginReport>('plugins')
      return r
    },
    pluginActions: {
      pickZip: async () => (await invoke<string | null>('pick_plugin')) ?? undefined,
      prepare: (source: PluginSource) => invoke('prepare_plugin', { source }),
      prepareUpdate: (id, tag) => invoke('prepare_update', { id, tag: tag ?? null }),
      commit: (token) => invoke('commit_plugin', { token }),
      cancel: (token) => invoke('cancel_plugin', { token }),
      latest: (id) => invoke('plugin_latest', { id }),
      setPrerelease: (id, prerelease) => invoke('set_plugin_prerelease', { id, prerelease }),
      remove: (id) => invoke('remove_plugin', { id }),
      setEnabled: (id, dev, enabled) => invoke('set_plugin_enabled', { id, dev, enabled }),
      setSetting,
      setChoice: (kind, value, plugin) => invoke('set_plugin_choice', { kind, value, plugin: plugin ?? null }),
    },
    async itemView(id) {
      const viewOf = async (v: TauriView | null): Promise<ItemView | null> => {
        if (!v) return null
        if (v.kind === 'ui') {
          const url = pluginUrl(v.plugin, v.module)
          const mod = await loadUi(url).catch((e: unknown) => console.warn('スクリプトを読めない', e))
          const then = v.then
          if (!then) return { kind: 'ui', plugin: v.plugin, url }
          return mod && !mod.mount ? viewOf(then) : { kind: 'ui', plugin: v.plugin, url, fallback: () => viewOf(then) }
        }
        if (v.kind === 'link') return { kind: 'link', url: v.url }
        if (v.kind !== 'decoded') return { kind: v.kind }
        const png = await invoke<ArrayBuffer>('item_decoded', { id })
        return { kind: 'image', url: URL.createObjectURL(new Blob([png], { type: 'image/png' })) }
      }
      return viewOf(await invoke<TauriView | null>('item_view', { id }))
    },
    itemDetails: (id) => invoke<ItemDetails>('item_details', { id }),
    onDetails: (fn) =>
      unlistenOf(
        listen<{ id: string; rows: ItemDetails['rows'] }>('item-details', ({ payload: p }) => fn(p.id, p.rows)),
      ),
    async itemInspections(id) {
      const got = await invoke<TauriInspection[]>('item_inspections', { id })
      return got.map(({ name, ...s }): InspectSection => {
        const i = inspects.get(s.plugin)
        return { ...s, label: i?.label ?? name, ...(i && { ui: i.ui }) }
      })
    },
    // すべての値を読み終えるまでに届いた知らせは、読んだ値に重ねるために取っておく
    watchFilters(fn) {
      let live = true
      let held: ItemFilters[] | undefined = []
      const off = listen<ItemFilters>('item-filters', ({ payload }) => {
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
    itemMenu: (ids) => invoke<MenuGroup[]>('item_menu', { ids }),
    runItemMenu: async (ids, plugin, entry) =>
      menuResultOf(await invoke<MenuDone>('run_item_menu', { ids, plugin, entry })),
    async waveform(id) {
      const wave = new Uint8Array(await invoke<ArrayBuffer>('waveform', { id }))
      return wave.length > 0 ? wave : null
    },
    uiApi,
    ownApi,
    pageApi,
    op,
    notes: () => notes,
    async renderCode(plugin, lang, source) {
      const b = new Uint8Array(await invoke<ArrayBuffer>('render_code', { plugin, lang, source }))
      // Rust は PNG をそのまま、SVG を UTF-8 で返す。PNG の先頭の 0x89 は UTF-8 の文字の先頭にならない
      return b[0] === 0x89 ? { png: b } : { svg: new TextDecoder().decode(b) }
    },
    pluginFetch: fetchVia,
    uiUrl: (ui) => pluginUrl(ui.plugin, ui.module),
    linkPlugin: (url) => handlerOf(links, url)?.plugin,
    linkOf(url, part) {
      const h = handlerOf(links, url)
      return {
        url,
        ui: h?.parts.includes(part) ? { url: pluginUrl(h.plugin, h.module), api: linkApi(url, h.plugin) } : undefined,
        page: () => invoke<Page>('link_page', { url }),
      }
    },
    linkThumb(url) {
      let t = linkThumbs.get(url)
      if (!t) {
        t = invoke<ArrayBuffer>('link_thumbnail', { url }).then((png) =>
          png.byteLength ? new Blob([png], { type: 'image/png' }) : undefined,
        )
        linkThumbs.set(url, t)
        t.catch(() => linkThumbs.delete(url))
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
      onFocus: (fn) => {
        const off = listen<string>('browser-focus', ({ payload }) => fn(payload))
        return () => void off.then((f) => f())
      },
      hide: (key) => invoke('browser_hide', { key }),
      close: (key) => invoke('browser_close', { key }),
      onMoved: (fn) => {
        const off = listen<PageAt & { key: string }>('browser-url', ({ payload: { key, ...page } }) => fn(key, page))
        return () => void off.then((f) => f())
      },
      onPopup: (fn) => {
        const off = listen<{ key: string; url: string }>('browser-popup', ({ payload }) => fn(payload.key, payload.url))
        return () => void off.then((f) => f())
      },
      onAudio: (fn) => {
        const off = listen<{ key: string; playing: boolean }>('browser-audio', ({ payload }) =>
          fn(payload.key, payload.playing),
        )
        return () => void off.then((f) => f())
      },
    },
  }
}
