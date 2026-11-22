import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import {
  type ItemUrls,
  type StoredChanged,
  type StoredGroup,
  type CustomThumb,
  type StoredItem,
  type StoredLibrary,
  type StoredProject,
  toChanged,
  toGroup,
  toItem,
  toOpened,
  toProject,
} from './stored'
import type { Thumbnail } from '../model/library'
import type {
  CapPart,
  CodeInfo,
  CoverInfo,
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
import type { Caller, ExcerptBudget, ExcerptPart, Fetched, LinkApi, OwnApi } from '../../plugins/sdk'
import { handlerOf, iconThumbnail, imageThumbnail, isSiteIcon, pageOf, pageRows } from '../plugins/links'
import {
  EDGE,
  ThumbnailTimeout,
  type UiApi,
  type UiItem,
  type UiModule,
  loadUi,
  uiLinkDetails,
  uiLinkExcerpt,
  uiLinkThumbnail,
} from '../plugins/ui'
import { waveform } from '../media/waveform'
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
  Developer,
  Dropped,
  FileDrag,
  HookFailed,
  KnownLibrary,
  MenuResult,
  ThumbApplied,
  PageAt,
  RemoteAsk,
  RemoteStatus,
  SavedTabs,
  Suggestions,
  UnusedPlugin,
} from './types'

type TauriItem = StoredItem & { file: string; thumb?: string; standardThumb?: string }

const customUrl = (file: string, c: CustomThumb) => `${convertFileSrc(file)}?v=${c.stamp}`

const urlsOf = (it: TauriItem): ItemUrls => {
  const thumb = it.thumb && (it.customThumb ? customUrl(it.thumb, it.customThumb) : convertFileSrc(it.thumb))
  return {
    src: it.note ? undefined : convertFileSrc(it.file),
    thumb,
    jacket: it.customThumb?.jacket ? thumb : it.standardThumb && convertFileSrc(it.standardThumb),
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
  app?: boolean
  module?: string
}

type TauriLibrary = StoredLibrary<TauriItem> & {
  links: LinkInfo[]
  scripts: ScriptInfo[]
  notes: { code: TauriCode[]; core: string[] }
}

/** プラグインを読み直した回数。組み込み UI の ES モジュールは URL ごとに使い回すので、URL に付けて読み直させる。 */
let uiVersion = 0

const pluginUrl = (plugin: string, path: string) =>
  `${convertFileSrc('', 'plugin') + [plugin, ...path.split('/')].map(encodeURIComponent).join('/')}?v=${uiVersion}`

/** 見出しに載せられるよう、ASCII でない文字を \uXXXX にした JSON。 */
const asciiJson = (v: unknown) =>
  JSON.stringify(v).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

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
    Object.entries(modOf(s, 'page')?.screens ?? {}).map(([id, d]) => ({
      id,
      label: d.label,
      icon: d.icon,
      place: d.place ?? true,
      plugin: s.plugin,
      module: s.module,
    })),
  )
  const covers = scripts.flatMap((s): CoverInfo[] =>
    Object.entries(modOf(s, 'page')?.covers ?? {}).map(([card, d]) => ({
      card,
      label: d.label,
      note: d.note ?? '',
      on: d.on ?? ['tag', 'project'],
      multiple: d.multiple ?? false,
      plugin: s.plugin,
      module: s.module,
    })),
  )
  const slash = scripts.flatMap((s): SlashInfo[] =>
    (modOf(s, 'note')?.slash ?? []).map((i) => ({
      plugin: s.plugin,
      label: i.label,
      icon: i.icon,
      keys: i.keys ?? '',
      insert: i.insert,
    })),
  )
  /** スクリプトがその言語の code を書き出していればスクリプトが、なければ WASM が描く。 */
  const codeOf = (c: TauriCode): CodeInfo[] => {
    if (c.module && mods.get(c.plugin)?.code?.[c.lang])
      return [{ lang: c.lang, plugin: c.plugin, by: 'script', module: c.module }]
    if (c.wasm) return [{ lang: c.lang, plugin: c.plugin, by: 'wasm' }]
    return c.app ? [{ lang: c.lang, plugin: c.plugin, by: 'app' }] : []
  }
  /** links のスクリプトが書き出しているもの。 */
  const linkOf = (l: LinkInfo): ShownLink => {
    const fns = mods.get(l.plugin)?.links ?? {}
    return { ...l, parts: LINK_PARTS.flatMap(([p, fn]) => (typeof Reflect.get(fns, fn) === 'function' ? [p] : [])) }
  }
  return { screens, covers, slash, codeOf, linkOf }
}

/** 受け持つものと、links の書き出しの名前。 */
const LINK_PARTS: readonly [Part, string][] = [
  ['thumbnail', 'thumbnail'],
  ['view', 'mount'],
  ['details', 'details'],
  ['excerpt', 'excerpt'],
  ['hover', 'hover'],
  ['embed', 'embed'],
]

/** URL のホスト名ごとに受け持つプラグインと、そのスクリプトが書き出しているもの。 */
type ShownLink = LinkInfo & { parts: Part[] }

const at = (p: { x: number; y: number }) => ({ x: p.x / devicePixelRatio, y: p.y / devicePixelRatio })

/** owner は呼ぶ元のプラグイン。右クリックメニューは拡張子と別に決まるので、これで WASM を選ぶ。 */
const callerOf = <M extends object>(item: UiItem, part: CapPart, owner: string, plugin?: string): Caller<M> => ({
  call: async (method: string, ...args: unknown[]) => {
    const r = await invoke<string>('plugin_call', {
      id: item.id,
      part,
      plugin,
      owner,
      method,
      args: JSON.stringify(args[0] ?? null),
    })
    return r === '' ? undefined : JSON.parse(r)
  },
})

const bytesOf = async (b: Blob | ArrayBuffer | Uint8Array) =>
  b instanceof Uint8Array ? b : new Uint8Array(b instanceof Blob ? await b.arrayBuffer() : b)

/**
 * Rust に渡す区間。頭の 4 バイトが区間の形の JSON の長さで、JSON、中身と続く。
 * 形は src-tauri/core/src/ai/content.rs の SentPart と合わせる。
 */
async function packParts(parts: ExcerptPart[]) {
  const chunks: Uint8Array[] = []
  const sent = []
  for (const p of parts) {
    const images = await Promise.all((p.images ?? []).map(bytesOf))
    const audio = p.audio && (await bytesOf(p.audio))
    chunks.push(...images, ...(audio ? [audio] : []))
    sent.push({ start: p.start, end: p.end, images: images.map((b) => b.length), audio: audio?.length, text: p.text })
  }
  const head = new TextEncoder().encode(JSON.stringify(sent))
  const out = new Uint8Array(4 + head.length + chunks.reduce((n, c) => n + c.length, 0))
  new DataView(out.buffer).setUint32(0, head.length, true)
  out.set(head, 4)
  let pos = 4 + head.length
  for (const c of chunks) {
    out.set(c, pos)
    pos += c.length
  }
  return out
}

const putContent = async (job: number, body: Uint8Array, headers: Record<string, string>) => {
  await invoke('put_content', body, { headers: { job: `${job}`, ...headers } }).catch((e: unknown) =>
    console.warn('区間を渡せない', e),
  )
}

/** 頭の 4 バイトが見出しの JSON の長さで、JSON、中身と続く。src-tauri/core/src/plugin/api/call.rs の plugin_fetch と合わせる。 */
const fetchVia = async (plugin: string | undefined, url: string): Promise<Fetched> => {
  const b = new Uint8Array(await invoke<ArrayBuffer>('plugin_fetch', { plugin: plugin ?? null, url }))
  const n = new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true)
  const head: { status: number; url: string; type?: string } = JSON.parse(
    new TextDecoder().decode(b.subarray(4, 4 + n)),
  )
  return { ...head, body: b.slice(4 + n) }
}

/** 本体が取りに行く（どの links にも当てはまらない URL の OGP など）。 */
const hostFetch = (u: string) => fetchVia(undefined, u)

const idsOf = (xs: ({ id: string } | undefined)[]) => xs.flatMap((it) => (it ? [it.id] : []))

const setSetting = (plugin: string, key: string, value: SettingValue) =>
  invoke<void>('set_plugin_setting', { id: plugin, key, value })

export function tauriBackend(): Backend {
  // 開いた直後からサムネイルが届くので、画面が受け取れるようになるまで溜めておく
  const ready: [string, Thumbnail][] = []
  const subs = new Set<(id: string, thumb: Thumbnail) => void>()
  const thumbed = new Set<string>()
  const sendThumb = (id: string, t: Thumbnail) => {
    if (!('info' in t)) thumbed.add(id)
    if (subs.size) for (const cb of subs) cb(id, t)
    else ready.push([id, t])
  }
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
        const url = p.custom ? customUrl(p.file, p.custom) : convertFileSrc(p.file)
        sendThumb(p.id, {
          url,
          ratio: p.width / p.height,
          wave: p.wave,
          icon: !p.custom && isSiteIcon(p.width, p.height),
          ...(p.custom && {
            custom: true,
            jacket: p.custom.jacket ? url : p.standard && convertFileSrc(p.standard),
          }),
        })
      }),
      // 出し方が変わった。音声と分かったら波形を作る
      listen<{ id: string; name: string; ext: string; fit: Fit; media?: Media }>('thumbnail-info', ({ payload: p }) => {
        sendThumb(p.id, { info: { fit: p.fit, ...(p.media && { media: p.media }) } })
        void makeWaves([{ id: p.id, name: p.name, ext: p.ext, note: false, media: p.media }])
      }),
    ]))
  // 写しから開いたあとの突き合わせの結果も、画面が受け取れるようになるまで溜めておく
  const changes: Changed[] = []
  const changeSubs = new Set<(c: Changed) => void>()
  let listeningChanges: Promise<unknown> | undefined
  const listenChanges = () =>
    (listeningChanges ??= listen<StoredChanged<TauriItem>>('library-changed', (e) => {
      const c = toChanged(e.payload, new Date(), formats, urlsOf)
      const items = e.payload.items.toSorted((a, b) => b.mtime - a.mtime)
      void makeLinkThumbs(items)
      void makeWaves(items)
      if (changeSubs.size) for (const cb of changeSubs) cb(c)
      else changes.push(c)
    }))
  let formats = new Map<string, FormatInfo>()
  let links = new Map<string, ShownLink>()
  let notes: NotesInfo = { code: [], slash: [], core: [] }
  let covers: CoverInfo[] = []
  // 前に開いていた画面が出した外のページは、読み直すと持ち主がいなくなる
  void invoke('browser_close_all').catch((e: unknown) => console.warn('外のページを閉じられない', e))

  // 落としたもののパスは画面に渡さず、取り込むときまでここで持つ
  let dropped: string[] = []

  const ownApi = (plugin: string): OwnApi => ({
    settings: () => invoke('plugin_settings', { plugin }),
    setSetting: (key, value) => setSetting(plugin, key, value),
    getData: async (key) => (await invoke<string | null>('plugin_data', { plugin, key })) ?? undefined,
    setData: (key, value) => invoke('set_plugin_data', { plugin, key, value: value ?? null }),
  })

  const uiApi = (item: UiItem, part: CapPart, plugin: string): UiApi => ({
    item,
    read: async (offset, length) =>
      new Uint8Array(await invoke<ArrayBuffer>('plugin_read', { id: item.id, offset, length })),
    ...callerOf(item, part, plugin),
    plugin: (dep) => callerOf(item, part, plugin, dep),
    ...ownApi(plugin),
  })

  const linkApi = (url: string, plugin: string): LinkApi => ({
    url,
    fetch: (u) => fetchVia(plugin, u),
    ...ownApi(plugin),
  })

  const linkThumbs = new Map<string, Promise<Blob | undefined>>()
  const linkThumbnail = async (url: string) => {
    const h = handlerOf(links, url)
    if (h?.parts.includes('thumbnail')) return uiLinkThumbnail(pluginUrl(h.plugin, h.module), linkApi(url, h.plugin))
    const p = await pageOf(url, hostFetch)
    const image = p.image && (await imageThumbnail(p.image, hostFetch, EDGE).catch(() => null))
    return image || iconThumbnail(p, hostFetch)
  }

  const linkDetails = async (d: ItemDetails, url: string): Promise<ItemDetails> => {
    const h = handlerOf(links, url)
    const rows = await (
      h?.parts.includes('details')
        ? uiLinkDetails(pluginUrl(h.plugin, h.module), linkApi(url, h.plugin))
        : pageOf(url, hostFetch).then(pageRows)
    ).catch((err: unknown) => {
      console.warn(`URL の詳細を足せない: ${url}`, err)
      return []
    })
    return { size: d.size, rows, url }
  }

  interface MenuDone {
    output: MenuOutput | null
    copy: string | null
    items: TauriItem[]
    saved?: string
    failed: string[]
  }

  const menuResultOf = (d: MenuDone): MenuResult => {
    void makeLinkThumbs(d.items)
    void makeWaves(d.items)
    const now = new Date()
    return {
      output: d.output ?? undefined,
      copy: d.copy ?? undefined,
      items: d.items.map((it) => toItem(it, now, formats, urlsOf(it))),
      saved: d.saved,
      failed: d.failed,
    }
  }

  const lateThumb = (it: TauriItem) => (e: unknown) => {
    if (!(e instanceof ThumbnailTimeout)) throw e
    console.warn(`サムネイルが ${e.ms / 1000} 秒で作り終わらない: ${it.name}.${it.ext}`)
    sendThumb(it.id, { failed: true })
    return null
  }

  const makeLinkThumb = async (it: TauriItem) => {
    const v = await invoke<TauriView | null>('item_view', { id: it.id })
    const t = v?.kind === 'link' && (await linkThumbnail(v.url).catch(lateThumb(it)))
    if (!t) return
    const headers: Record<string, string> = { id: it.id }
    if (t.width && t.height) Object.assign(headers, { width: `${t.width}`, height: `${t.height}` })
    const png = t.png instanceof Uint8Array ? t.png : new Uint8Array(await new Response(t.png).arrayBuffer())
    await invoke('put_thumbnail', png, { headers })
  }

  // ショートカットのサムネイルは、画面で 1 つずつ作って Rust に置かせる（できたら thumbnail が届く）
  const uiQueue: TauriItem[] = []
  let making: TauriItem | undefined
  let seen = new Set<string>()
  const nextUi = () => {
    const i = uiQueue.findIndex((it) => seen.has(it.id))
    return uiQueue.splice(Math.max(i, 0), 1)[0]
  }
  const makeLinkThumbs = async (items: TauriItem[]) => {
    uiQueue.push(...items.filter((it) => !it.note && !it.thumb && formats.get(it.ext)?.link))
    if (making) return
    try {
      for (let it = nextUi(); it; it = nextUi()) {
        making = it
        try {
          await makeLinkThumb(it)
        } catch (e) {
          console.warn(`サムネイルを作れない: ${it.name}.${it.ext}`, e)
        }
      }
    } finally {
      making = undefined
    }
  }

  // 波形は、画面で 1 つずつ作って Rust に置かせる。サムネイルがまだなければ、Rust が波形を描いてサムネイルにする
  type WaveItem = Pick<TauriItem, 'id' | 'name' | 'ext' | 'note' | 'media' | 'thumb'>
  const waveQueue: WaveItem[] = []
  const waveIds = new Set<string>()
  let waving: WaveItem | undefined
  const makeWave = async (it: WaveItem) => {
    const { waveLimit } = await invoke<AppSettings>('app_settings')
    const read = async (offset: number, length: number) =>
      new Uint8Array(await invoke<ArrayBuffer>('plugin_read', { id: it.id, offset, length }))
    const wave = await waveform(it.ext, read, waveLimit * 1000)
    await invoke('put_waveform', wave, { headers: { id: it.id } })
  }
  const makeWaves = async (items: WaveItem[]) => {
    const want = items.filter((it) => !it.note && !waveIds.has(it.id) && it.media === 'audio')
    if (!want.length) return
    const missing = new Set(await invoke<string[]>('missing_waveforms', { ids: want.map((it) => it.id) }))
    for (const it of want)
      if (missing.has(it.id) && !waveIds.has(it.id)) {
        waveIds.add(it.id)
        waveQueue.push(it)
      }
    if (waving) return
    try {
      for (let it = waveQueue.shift(); it; it = waveQueue.shift()) {
        waving = it
        try {
          await makeWave(it)
        } catch (e) {
          console.warn(`波形を作れない: ${it.name}.${it.ext}`, e)
          if (!it.thumb && !thumbed.has(it.id)) sendThumb(it.id, { failed: true })
        } finally {
          waveIds.delete(it.id)
        }
      }
    } finally {
      waving = undefined
    }
  }

  // 自動分類で読む区間のうち、ショートカットの URL を受け持つ links のスクリプトが作るもの。Rust が頼んできたものを 1 つずつ作って返す
  interface ContentWanted extends UiRef {
    job: number
    name: string
    url: string
  }
  let contentQueue: ContentWanted[] = []
  let contentStop = new AbortController()
  let contentBudget: ExcerptBudget | undefined
  let contenting = false
  const makeContents = async () => {
    if (contenting) return
    contenting = true
    try {
      for (let w = contentQueue.shift(); w; w = contentQueue.shift()) {
        const budget = contentBudget
        if (!budget) break
        const started = performance.now()
        const ms = () => `${performance.now() - started}`
        try {
          const module = pluginUrl(w.plugin, w.module)
          const parts = await uiLinkExcerpt(module, linkApi(w.url, w.plugin), budget, contentStop.signal)
          await putContent(w.job, await packParts(parts), { ms: ms() })
        } catch (e) {
          await putContent(w.job, new Uint8Array(), {
            error: asciiJson(e instanceof Error ? e.message : String(e)),
            ms: ms(),
          })
        }
      }
    } finally {
      contenting = false
    }
  }
  let listeningContent: Promise<unknown> | undefined
  let suggestions: Suggestions | undefined
  const suggestionSubs = new Set<(s: Suggestions) => void>()
  let listeningSuggestions: Promise<unknown> | undefined
  const listenSuggestions = () =>
    (listeningSuggestions ??= listen<Suggestions>('suggestions-changed', (e) => {
      suggestions = e.payload
      for (const cb of suggestionSubs) cb(e.payload)
    }))

  const listenContent = () =>
    (listeningContent ??= listen<{ items: ContentWanted[]; budget?: ExcerptBudget }>('content-wanted', (e) => {
      contentStop.abort()
      contentStop = new AbortController()
      contentQueue = [...e.payload.items]
      contentBudget = e.payload.budget
      void makeContents()
    }))

  const openedOf = async (s: TauriLibrary) => {
    formats = new Map(s.formats.map((f) => [f.ext, f]))
    const from = await fromScripts(s.scripts)
    links = new Map(s.links.map((l) => [l.host, from.linkOf(l)]))
    notes = { code: s.notes.code.flatMap(from.codeOf), slash: from.slash, core: s.notes.core }
    covers = from.covers
    const items = s.items.toSorted((a, b) => b.mtime - a.mtime)
    void makeLinkThumbs(items)
    void makeWaves(items)
    return { ...toOpened(s, new Date(), urlsOf), screens: from.screens }
  }
  const stopFront = () => {
    uiQueue.length = 0
    for (const it of waveQueue.splice(0)) waveIds.delete(it.id)
  }
  let archiveJob = 0
  const archiveThumbs = new Map<number, (t: ArchiveThumb) => void>()
  let listeningArchive: Promise<unknown> | undefined
  /** 音声と分かった中のファイル。波形を作って返す。 */
  interface ArchiveSource {
    job: number
    id: string
    name: string
    ext: string
  }
  const makeArchiveWave = async (s: ArchiveSource) => {
    try {
      const { waveLimit } = await invoke<AppSettings>('app_settings')
      const read = async (offset: number, length: number) =>
        new Uint8Array(await invoke<ArrayBuffer>('plugin_read', { id: s.id, offset, length }))
      const wave = await waveform(s.ext, read, waveLimit * 1000)
      await invoke('archive_put_wave', wave, { headers: { job: `${s.job}` } })
    } catch (e) {
      console.warn(`波形を作れない: ${s.name}.${s.ext}`, e)
    }
    await invoke('archive_source_done', { job: s.job })
  }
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
    (listeningArchive ??= Promise.all([
      listen<ArchiveNews>('archive-thumbnail', ({ payload: p }) =>
        archiveThumbs.get(p.job)?.(
          p.file
            ? {
                path: p.path,
                url: convertFileSrc(p.file),
                width: p.width,
                height: p.height,
                wave: p.wave,
                ...(p.fit && { fit: p.fit }),
                ...(p.media && { media: p.media }),
              }
            : { path: p.path, failed: true },
        ),
      ),
      listen<ArchiveSource>('archive-source', ({ payload }) => void makeArchiveWave(payload)),
    ]))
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
        return { id: r.id, url: convertFileSrc(r.file) }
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
  const frontBusy = () => !!(making || waving)
  const frontIdle = async () => {
    while (frontBusy()) await new Promise((r) => setTimeout(r, 50))
  }

  return {
    archive,
    async open() {
      suggestions = undefined
      await Promise.all([listenThumbs(), listenChanges(), listenContent(), listenSuggestions()])
      for (const it of waveQueue.splice(0)) waveIds.delete(it.id)
      return openedOf(await invoke<TauriLibrary>('open_library'))
    },
    async pluginWork() {
      const thumbnails = [...new Set([...idsOf([...uiQueue, making]), ...(await invoke<string[]>('plugin_work'))])]
      return { thumbnails, waveforms: idsOf([...waveQueue, waving]), hooks: await invoke<string[]>('hook_work') }
    },
    onHookFailed(fn) {
      const off = listen<HookFailed>('hook-failed', (e) => fn(e.payload))
      return () => void off.then((f) => f())
    },
    async stopPluginWork(part) {
      if (part === 'hook') return invoke('stop_hooks')
      if (part !== 'thumbnail') for (const it of waveQueue.splice(0)) waveIds.delete(it.id)
      if (part === 'waveform') return
      uiQueue.length = 0
      await invoke('stop_plugin_work')
    },
    seenThumbs(ids) {
      seen = new Set(ids)
      void invoke('seen_thumbs', { ids })
    },
    checking: () => invoke<boolean>('checking'),
    async reloadPlugins(wait) {
      if (!wait) stopFront()
      await frontIdle()
      const s = await invoke<TauriLibrary>('reload_plugins', { wait })
      uiVersion++
      return openedOf(s)
    },
    async saveItem(id, patch) {
      const it = await invoke<TauriItem | null>('save_item', { id, patch })
      return it ? toItem(it, new Date(), formats, urlsOf(it)) : undefined
    },
    async moveItem(id, place) {
      const it = await invoke<TauriItem>('move_item', { id, place })
      return toItem(it, new Date(), formats, urlsOf(it))
    },
    async renameItem(id, name) {
      const it = await invoke<TauriItem>('rename_item', { id, name })
      return toItem(it, new Date(), formats, urlsOf(it))
    },
    noteLeft: (id) => invoke('note_left', { id }),
    deleteItem: (id) => invoke('delete_item', { id }),
    pickThumb: (id) => invoke<ThumbApplied | null>('pick_custom_thumb', { id }),
    pasteThumb: (id) => invoke<ThumbApplied>('paste_custom_thumb', { id }),
    clearThumb: (id) => invoke('clear_custom_thumb', { id }),
    saveState: (state) => invoke('save_state', { state }),
    tagHistory: () => invoke<string[]>('tag_history'),
    saveTagHistory: (tags) => invoke('save_tag_history', { tags }),
    openHistory: () => invoke<string[]>('open_history'),
    saveOpenHistory: (ids) => invoke('save_open_history', { ids }),
    tabs: async () => (await invoke<SavedTabs | null>('tabs')) ?? undefined,
    saveTabs: (tabs) => invoke('save_tabs', { tabs }),
    async createNote(name, place) {
      const it = await invoke<TauriItem>('create_note', { name, place })
      return toItem(it, new Date(), formats, urlsOf(it))
    },
    async createProject(name) {
      return toProject(await invoke<StoredProject>('create_project', { name }), new Date())
    },
    saveProject: (name, cover) => invoke('save_project', { name, cover }),
    renameProject: (from, to) => invoke('rename_project', { from, to }),
    deleteProject: (name) => invoke('delete_project', { name }),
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
      onOpen(cb) {
        const take = () => void invoke<string | null>('take_remote_open').then((id) => id && cb(id))
        const off = listen('remote-open', take)
        void off.then(take)
        return () => void off.then((f) => f())
      },
    },
    contentSearch: {
      prepare: () => invoke('prepare_content_search'),
      search: (query) => invoke<ContentHit[]>('search_content', { query }),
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
      const r = await invoke<{ items: TauriItem[]; groups: StoredGroup[]; skipped: number; failed: string[] }>(
        'import_files',
        { paths: dropped, place },
      )
      const now = new Date()
      void makeLinkThumbs(r.items)
      void makeWaves(r.items)
      return {
        items: r.items.map((it) => toItem(it, now, formats, urlsOf(it))),
        groups: r.groups.map((g) => toGroup(g, now)),
        skipped: r.skipped,
        failed: r.failed,
      }
    },
    async importData(file, place) {
      const it = await invoke<TauriItem>('import_data', await file.arrayBuffer(), {
        headers: { meta: asciiJson([file.name, place]) },
      })
      void makeLinkThumbs([it])
      void makeWaves([it])
      return toItem(it, new Date(), formats, urlsOf(it))
    },
    onThumbnail(cb) {
      for (const [id, t] of ready.splice(0)) cb(id, t)
      subs.add(cb)
      return () => subs.delete(cb)
    },
    onChanged(cb) {
      for (const c of changes.splice(0)) cb(c)
      changeSubs.add(cb)
      return () => changeSubs.delete(cb)
    },
    plugins: () => invoke<PluginReport>('plugins'),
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
          return mod && !mod.mount && v.then ? viewOf(v.then) : { kind: 'ui', plugin: v.plugin, url }
        }
        if (v.kind === 'link') return { kind: 'link', url: v.url }
        if (v.kind !== 'decoded') return { kind: v.kind }
        const png = await invoke<ArrayBuffer>('item_decoded', { id })
        return { kind: 'image', url: URL.createObjectURL(new Blob([png], { type: 'image/png' })) }
      }
      return viewOf(await invoke<TauriView | null>('item_view', { id }))
    },
    async itemDetails(id) {
      const d = await invoke<ItemDetails>('item_details', { id })
      return d.url ? linkDetails(d, d.url) : d
    },
    revealItem: (id) => invoke('reveal_item', { id }),
    openItemDefault: (id) => invoke('open_item_default', { id }),
    exportFile: async (name, data) =>
      (await invoke<string | null>('export_data', new TextEncoder().encode(data), {
        headers: { name: asciiJson(name) },
      })) ?? undefined,
    itemPath: (id) => invoke('item_path', { id }),
    itemMenu: (ids) => invoke<MenuGroup[]>('item_menu', { ids }),
    runItemMenu: async (ids, plugin, entry) =>
      menuResultOf(await invoke<MenuDone>('run_item_menu', { ids, plugin, entry })),
    async waveform(id) {
      const wave = new Uint8Array(await invoke<ArrayBuffer>('waveform', { id }))
      return wave.length > 0 ? wave : null
    },
    uiApi,
    ownApi,
    op: (method, params) => invoke('run_op', { method, params }),
    notes: () => notes,
    covers: () => covers,
    async renderCode(plugin, lang, source) {
      const b = new Uint8Array(await invoke<ArrayBuffer>('render_code', { plugin, lang, source }))
      // Rust は PNG をそのまま、SVG を UTF-8 で返す。PNG の先頭の 0x89 は UTF-8 の文字の先頭にならない
      return b[0] === 0x89 ? { png: b } : { svg: new TextDecoder().decode(b) }
    },
    pluginFetch: (plugin, url) => fetchVia(plugin, url),
    uiUrl: (ui) => pluginUrl(ui.plugin, ui.module),
    linkOf(url, part) {
      const h = handlerOf(links, url)
      return {
        url,
        ui: h?.parts.includes(part) ? { url: pluginUrl(h.plugin, h.module), api: linkApi(url, h.plugin) } : undefined,
        page: () => pageOf(url, hostFetch),
      }
    },
    linkThumb(url) {
      let t = linkThumbs.get(url)
      if (!t) {
        t = linkThumbnail(url).then((x) =>
          x && !isSiteIcon(x.width, x.height)
            ? x.png instanceof Blob
              ? x.png
              : new Blob([new Uint8Array(x.png)])
            : undefined,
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
    },
  }
}
