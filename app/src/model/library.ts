import { untrack } from 'solid-js'
import { BUILTIN_FORMATS } from '../plugins/builtin'
import { hostOf } from '../plugins/links'
import type { Fit, FormatInfo, Media } from '../plugins/types'
import { type Folder, isFolderItem, splitType } from './folder'

export interface TagCandidate {
  tag: string
  /** 確度（0〜1）。まだないタグは null */
  p: number | null
  on: boolean
}

export interface PlaceCandidate {
  folder: string
  /** 確度（0〜1） */
  p: number
  on: boolean
}

export interface Suggestion {
  tags: TagCandidate[]
  /** フォルダの候補。どこにも入っていない項目だけに出す */
  places: PlaceCandidate[]
  order: number
  /** 提案元。AI のときは ai */
  by: string
  /** 初めて提案した時刻（ミリ秒） */
  at: number
}

export interface Item {
  id: string
  note: boolean
  name: string
  /** 入っているいちばん内側のフォルダの ID。ライブラリの直下なら null */
  folder: string | null
  tags: string[]
  moved: number
  /** 更新した時刻（ミリ秒）。同じ日のものを並べるのに使う */
  mtime?: number
  hue: number
  ratio: number
  ext: string
  memo: string
  /** 取得元のページなど。ショートカット（.url）はリンク先 */
  url?: string
  /** ノートの本文を平文にした先頭。本文は開いたときに読む */
  excerpt?: string
  /** ノートの本文にあるリンク先の ID */
  links?: string[]
  aliases?: string[]
  suggestion?: Suggestion
  src?: string
  thumb?: string
  /** thumb を波形から描いたもの */
  waveThumb?: boolean
  /** thumb が利用者の設定した画像 */
  customThumb?: boolean
  /** customThumb のときに再生画面で使うジャケット */
  jacketSrc?: string
  /** サムネイルを作れなかった */
  thumbFailed?: boolean
  /** サムネイルの代わりに出す印 */
  thumbMark?: 'lock' | 'note'
  /** thumb がサイトアイコン */
  thumbIcon?: boolean
  fit?: Fit
  /** 本体がそのまま出す種類。WASM の thumbnail が返す */
  media?: Media
  /** 大きさと先頭・末尾のハッシュ。同じものを重複とする */
  print?: string
}

/** 本文の書き換え。位置は UTF-16 で、書き換える前の本文のもの。 */
export interface TextChange {
  from: number
  to: number
  insert: string
}

/** 画面で書き換えた本文を、最後に読んだ本文とファイルの本文に合わせて書いた結果。 */
export interface Synced {
  /** ファイルにある本文。 */
  body: string
  /** 送った本文を body にする書き換え。前から順に、重ならず並ぶ。 */
  changes: TextChange[]
  /** 重なったアプリの外の本文を残したノート。 */
  copy?: Item
  /** 書き換えを取り消したプラグインの名前。 */
  dropped?: string
  item?: Item
}

export type TagCoverPart = { id: string; type: 'desc'; text: string }

export const TAG_COVER_TYPES: ReadonlySet<string> = new Set<TagCoverPart['type']>(['desc'])

/** 素材を置く場所。folder はフォルダの ID で、null はライブラリの直下 */
export interface Place {
  folder: string | null
}

export const ROOT: Place = { folder: null }

export const placeOf = (x: { folder: string | null }): Place => ({ folder: x.folder })

export const samePlace = (a: Place, b: Place) => a.folder === b.folder

export const LINK_SCHEME = 'patchouli:'

/** 埋め込みの大きさ。ふだんの大きさに対する %。リンク先の後ろに ?w=50% のように書き、100 のときは書かない */
export const EMBED_SCALES = [25, 50, 75, 100, 125, 150, 200]

/** リンク先の ID と、?w= に書いた埋め込みの大きさ。 */
export function targetOf(href: string): { id: string; scale: number } | undefined {
  if (!href.startsWith(LINK_SCHEME)) return undefined
  const [id = '', query = ''] = href.slice(LINK_SCHEME.length).split('?', 2)
  const w = Number(/(?:^|&)w=(\d+)%(?:&|$)/.exec(query)?.[1])
  return id ? { id, scale: EMBED_SCALES.includes(w) ? w : 100 } : undefined
}

export const hrefOf = (id: string, scale = 100) => `${LINK_SCHEME}${id}${scale === 100 ? '' : `?w=${scale}%`}`

const LINK_RE = /!?\[((?:\\.|[^\]\\])*)\]\(patchouli:([^)\s?]+)[^)\s]*\)/g

export function refsOf(body: string): string[] {
  const out = new Set<string>()
  for (const m of body.matchAll(LINK_RE)) if (m[2]) out.add(m[2])
  return [...out]
}

/** ファイル名に使えない文字と、末尾の . を消す。 */
export const fileSafe = (name: string) =>
  name
    // oxlint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .trim()
    .replace(/\.+$/, '')
    .trim()

/** リンク先ごとの、本文に最初に書いた表示名。リンク切れの名前に使う */
export function refLabelsOf(body: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of body.matchAll(LINK_RE))
    if (m[2] && !out.has(m[2])) out.set(m[2], (m[1] ?? '').replace(/\\([\\[\]])/g, '$1'))
  return out
}

export const inlineText = (s: string) =>
  s
    .replace(/!\[(?:\\.|[^\]\\])*\]\([^)]*\)/g, '')
    .replace(/\[((?:\\.|[^\]\\])*)\]\([^)]*\)/g, '$1')
    .replace(/[*`~]+/g, '')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')

export const FENCE_RE = /^ {0,3}(```|~~~)/

export interface Heading {
  level: number
  text: string
}

export function headingsOf(body: string): Heading[] {
  const out: Heading[] = []
  let fence = false
  for (const l of body.split('\n')) {
    if (FENCE_RE.test(l)) fence = !fence
    if (fence) continue
    const m = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l)
    if (m?.[1] && m[2]) out.push({ level: m[1].length, text: inlineText(m[2]) })
  }
  return out
}

export const NOTE_EXT = 'md'
export const NOTE_LABEL = 'ノート'
export const NOTE_RATIO = 0.8
/** サムネイルの代わりにアイコンを出すカードの縦横比。 */
export const ICON_RATIO = 1
/** フォルダの素材のカード（FolderItemCard）の縦横比。表紙の画像によらず同じにする。 */
export const FOLDER_ITEM_RATIO = 0.84
/** サムネイルができるまでのカードの縦横比。src-tauri/core/src/plugin/mod.rs の DEFAULT_RATIO と合わせる。 */
export const FRAME_RATIO = 1.6

/** サムネイルの大きさが分からないときのカードの縦横比。 */
export const frameRatio = (f?: FormatInfo) => (f?.thumbnail && !f.link ? FRAME_RATIO : ICON_RATIO)
/** インターネットショートカット。src-tauri/core/src/library/shortcut.rs と合わせる。 */
export const SHORTCUT_EXT = 'url'

export const toggled = <T>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])

export const hasTag = (it: Item, t: string) => it.tags.some((x) => x === t || x.startsWith(t + '/'))

/** どれかの項目に付いているタグと、その上の階層。hasTag が真になるタグの集まり。 */
export function tagsUsed(lib: Library) {
  const used = new Set<string>()
  for (const t of lib.tagGroups().keys()) {
    const parts = t.split('/')
    for (let k = 1; k <= parts.length; k++) used.add(parts.slice(0, k).join('/'))
  }
  return used
}

export interface Library {
  today: Date
  items: Item[]
  /** すべてのフォルダ。更新が新しい順 */
  folders: Folder[]
  /** ID → フォルダ */
  folderBy: Map<string, Folder>
  /** 拡張フォルダ。更新が新しい順 */
  extensions: Folder[]
  byId: Map<string, Item>
  byName: Map<string, Item>
  tagCovers: Map<string, TagCoverPart[]>
  pins: string[]
  backOf: (it: Item) => Item[]
  /** フォルダの中の項目。中のフォルダにあるものも含む */
  inFolder: (id: string) => Item[]
  /** place に直接ある項目 */
  inPlace: (place: Place) => Item[]
  /** place に直接あるフォルダ */
  foldersIn: (place: Place) => Folder[]
  /** 外側から順に並べたフォルダの並び。いちばん後ろが id のフォルダ */
  folderPath: (id: string) => Folder[]
  /** id のフォルダを含む、いちばん外側のフォルダ */
  topOf: (id: string | null) => Folder | undefined
  /** 「フォルダ / フォルダ / …」の形の名前。ライブラリの直下なら null */
  placeName: (place: Place) => string | null
  tagGroups: () => Map<string, Item[]>
  /** ほかの素材と print が同じ素材の ID */
  dups: () => Set<string>
  pending: () => Item[]
  formats: ReadonlyMap<string, FormatInfo>
  formatLabel: (it: Item) => string
}

const once = <T>(make: () => T) => {
  let made: { v: T } | undefined
  return () => (made ??= { v: make() }).v
}

function bucket<K>(items: Item[], key: (i: Item) => K) {
  const m = new Map<K, Item[]>()
  for (const i of items) {
    const k = key(i)
    const l = m.get(k)
    if (l) l.push(i)
    else m.set(k, [i])
  }
  return m
}

/** ライブラリの元になる値。 */
export interface LibrarySource {
  today: () => Date
  items: () => Item[]
  folders: () => Folder[]
  tagCovers: () => Map<string, TagCoverPart[]>
  pins: () => string[]
  formats: () => ReadonlyMap<string, FormatInfo>
}

/** 引くものを作って持つ方法。値では 1 度だけ作り、画面が読む形（libraryView.ts）では元が変わったら作り直す。 */
export type Cache = <T>(make: () => T) => () => T

/** 元の値に、引くもの（ID の表・フォルダの中・タグごとの項目など）を足す。引くものは使うときに作る。 */
export function libraryOf(src: LibrarySource, cache: Cache): Library {
  const { items, folders, formats } = src
  // 項目とフォルダの ID は変わらないので、ID の表は並びが変わったときだけ作り直す
  const byId = cache(() => {
    const l = items()
    return untrack(() => new Map(l.map((i) => [i.id, i])))
  })
  const byName = cache(() => new Map(items().map((i) => [i.name, i])))
  const folderBy = cache(() => {
    const l = folders()
    return untrack(() => new Map(l.map((f) => [f.id, f])))
  })
  const folderPath = (id: string) => {
    const by = folderBy()
    const out: Folder[] = []
    for (let f = by.get(id); f && !out.includes(f); f = f.parent ? by.get(f.parent) : undefined) out.unshift(f)
    return out
  }
  const below = (id: string) => {
    const ids = new Set([id])
    for (let n = 0; n !== ids.size;) {
      n = ids.size
      for (const f of folders()) if (f.parent && ids.has(f.parent)) ids.add(f.id)
    }
    return ids
  }
  const linked = cache(() => {
    const back = new Map<string, Item[]>()
    for (const n of items()) {
      if (!n.note) continue
      for (const r of n.links ?? []) {
        const t = byId().get(r)
        if (!t || t === n) continue
        const b = back.get(t.id)
        if (b) b.push(n)
        else back.set(t.id, [n])
      }
    }
    return back
  })
  const byFolder = cache(() => bucket(items(), (i) => i.folder))
  const byTag = cache(() => {
    const m = new Map<string, Item[]>()
    for (const i of items())
      for (const t of i.tags) {
        const l = m.get(t)
        if (l) l.push(i)
        else m.set(t, [i])
      }
    return m
  })
  const dups = cache(() => {
    const ids = new Set<string>()
    for (const [print, l] of bucket(items(), (i) => i.print))
      if (print && l.length > 1) for (const i of l) ids.add(i.id)
    return ids
  })
  const extensions = cache(() => folders().filter((f) => f.type !== null))
  const pending = cache(() =>
    items()
      .filter((i) => i.suggestion && !i.tags.length)
      .toSorted((a, b) => (a.suggestion?.order ?? 0) - (b.suggestion?.order ?? 0)),
  )
  // 中のフォルダの項目も含めた一覧は、項目のフォルダかフォルダの親が変わったら作り直す
  const inFolders = cache(() => {
    byFolder()
    for (const f of folders()) void f.parent
    return new Map<string, Item[]>()
  })
  return {
    get today() {
      return src.today()
    },
    get items() {
      return items()
    },
    get folders() {
      return folders()
    },
    get folderBy() {
      return folderBy()
    },
    get extensions() {
      return extensions()
    },
    get byId() {
      return byId()
    },
    get byName() {
      return byName()
    },
    get tagCovers() {
      return src.tagCovers()
    },
    get pins() {
      return src.pins()
    },
    backOf: (it) => linked().get(it.id) ?? [],
    inFolder: (id) => {
      const m = inFolders()
      let got = m.get(id)
      if (!got) {
        got = untrack(() => {
          const ids = below(id)
          const by = byFolder()
          if (ids.size === 1) return by.get(id) ?? []
          const out: Item[] = []
          for (const f of ids) {
            const list = by.get(f)
            if (list) for (const it of list) out.push(it)
          }
          return out
        })
        m.set(id, got)
      }
      return got
    },
    inPlace: (place) => byFolder().get(place.folder) ?? [],
    foldersIn: (place) => folders().filter((f) => f.parent === (place.folder ?? null)),
    folderPath,
    topOf: (id) => (id ? folderPath(id)[0] : undefined),
    placeName: (place) => {
      const names = place.folder ? folderPath(place.folder).map((f) => f.name) : []
      return names.length ? names.join(' / ') : null
    },
    tagGroups: byTag,
    dups,
    pending,
    get formats() {
      return formats()
    },
    formatLabel: (it) =>
      it.note
        ? NOTE_LABEL
        : (formats().get(it.ext)?.name ?? (isFolderItem(it.ext) ? splitType(it.ext).kind : it.ext.toUpperCase())),
  }
}

export function buildLibrary(
  items: Item[],
  folders: Folder[],
  today: Date,
  tagCovers = new Map<string, TagCoverPart[]>(),
  pins: string[] = [],
  formats: ReadonlyMap<string, FormatInfo> = BUILTIN_FORMATS,
): Library {
  return libraryOf(
    {
      today: () => today,
      items: () => items,
      folders: () => folders,
      tagCovers: () => tagCovers,
      pins: () => pins,
      formats: () => formats,
    },
    once,
  )
}

export const emptyFolder = (id: string, name: string, place: Place, now = new Date()): Folder => ({
  id,
  name,
  type: null,
  parent: place.folder,
  hue: 210,
  mtime: now.getTime(),
  touched: touchedLabel(now, now),
})

const rebuilt = (
  lib: Library,
  change: { items?: Item[]; folders?: Folder[]; tagCovers?: Map<string, TagCoverPart[]>; pins?: string[] },
) =>
  buildLibrary(
    change.items ?? lib.items,
    change.folders ?? lib.folders,
    lib.today,
    change.tagCovers ?? lib.tagCovers,
    change.pins ?? lib.pins,
    lib.formats,
  )

/** 新しいフォルダを先頭に足す。同じ ID があれば置き換える */
export const withFolder = (lib: Library, f: Folder) =>
  rebuilt(lib, { folders: [f, ...lib.folders.filter((x) => x.id !== f.id)] })

export const withToggledPin = (lib: Library, id: string) => rebuilt(lib, { pins: toggled(lib.pins, id) })

/** WASM の thumbnail が返した出し方。 */
export interface ThumbInfo {
  fit: Fit
  media?: Media
}

export type Thumbnail =
  | { url: string; ratio: number; wave?: boolean; icon?: boolean; custom?: boolean; jacket?: string | undefined }
  | { failed: true }
  | { info: ThumbInfo }

/** infos は、thumbs と同じときに届いた出し方。 */
export const withThumbs = (lib: Library, thumbs: Map<string, Thumbnail>, infos = new Map<string, ThumbInfo>()) =>
  rebuilt(lib, {
    items: lib.items.map((item) => {
      const info = infos.get(item.id)
      const i = info ? { ...item, fit: info.fit, media: info.media } : item
      const t = thumbs.get(i.id)
      if (!t) return i
      if ('info' in t) return { ...i, fit: t.info.fit, media: t.info.media }
      if ('failed' in t) return { ...i, thumbFailed: true }
      return {
        ...i,
        thumb: t.url,
        ratio: isFolderItem(i.ext) ? FOLDER_ITEM_RATIO : t.ratio,
        waveThumb: t.wave === true,
        thumbIcon: t.icon === true && !!lib.formats.get(i.ext)?.link,
        thumbFailed: false,
        customThumb: t.custom === true,
        jacketSrc: t.jacket,
      }
    }),
  })

export const retag = (from: string, to: string) => (t: string) =>
  t === from ? to : t.startsWith(from + '/') ? to + t.slice(from.length) : t

/** 付いているタグと、その上の階層、概要のあるタグ。 */
function tagNames(lib: Library) {
  const names = new Set(lib.tagCovers.keys())
  for (const i of lib.items)
    for (const t of i.tags) {
      const parts = t.split('/')
      for (let k = 1; k <= parts.length; k++) names.add(parts.slice(0, k).join('/'))
    }
  return names
}

/** 名前を変えると、すでにあるタグと重なるか。covers は、重なる組の両方に概要があるとき。 */
export function tagClash(lib: Library, from: string, to: string) {
  const re = retag(from, to)
  const names = tagNames(lib)
  const hits = [...names].filter((t) => re(t) !== t && names.has(re(t)) && re(re(t)) === re(t))
  const has = (t: string) => !!lib.tagCovers.get(t)?.length
  return { clash: hits.length > 0, covers: hits.some((t) => has(t) && has(re(t))) }
}

/** 変えた先がすでにあれば、keepFrom のときは元の概要を、そうでなければ変えた先の概要を残す。 */
export function withRenamedTag(lib: Library, from: string, to: string, keepFrom = false): Library {
  const re = retag(from, to)
  const items = lib.items.map((i) =>
    i.tags.some((t) => re(t) !== t) || i.suggestion?.tags.some((c) => re(c.tag) !== c.tag)
      ? {
          ...i,
          tags: [...new Set(i.tags.map(re))],
          suggestion: i.suggestion && {
            ...i.suggestion,
            tags: i.suggestion.tags.map((c) => ({ ...c, tag: re(c.tag) })),
          },
        }
      : i,
  )
  const covers = new Map([...lib.tagCovers].filter(([t]) => re(t) === t))
  for (const [t, c] of lib.tagCovers) if (re(t) !== t && (keepFrom || !covers.has(re(t)))) covers.set(re(t), c)
  return rebuilt(lib, { items, tagCovers: covers })
}

const withFolderChange = (lib: Library, id: string, change: Partial<Folder>) =>
  rebuilt(lib, { folders: lib.folders.map((f) => (f.id === id ? { ...f, ...change } : f)) })

/** cover を渡さなければ、概要を消す。 */
export function withTagCover(lib: Library, tag: string, cover?: TagCoverPart[]) {
  const covers = new Map(lib.tagCovers)
  if (cover) covers.set(tag, cover)
  else covers.delete(tag)
  return rebuilt(lib, { tagCovers: covers })
}

export const withRenamedFolder = (lib: Library, id: string, to: string) => withFolderChange(lib, id, { name: to })

/** 中の項目とフォルダは、消したフォルダの親に移す。 */
export const withoutFolder = (lib: Library, id: string) => {
  const parent = lib.folderBy.get(id)?.parent ?? null
  return rebuilt(lib, {
    items: lib.items.map((i) => (i.folder === id ? { ...i, folder: parent } : i)),
    folders: lib.folders.flatMap((f) => (f.id === id ? [] : f.parent === id ? [{ ...f, parent }] : [f])),
  })
}

export function newNoteName(lib: Library, name = '新しいノート') {
  let n = name
  for (let k = 2; lib.byName.has(n); k++) n = `${name} ${k}`
  return n
}

export const emptyNote = (id: string, name: string, place: Place = ROOT): Item => ({
  id,
  note: true,
  name,
  ...placeOf(place),
  ext: NOTE_EXT,
  tags: [],
  moved: 0,
  mtime: Date.now(),
  hue: 210,
  ratio: NOTE_RATIO,
  memo: '',
  aliases: [],
})

export const withItem = (lib: Library, it: Item) => withAdded(lib, [it])

export const withAdded = (lib: Library, items: Item[], folders: Folder[] = []) =>
  rebuilt(lib, {
    items: [...lib.items, ...items],
    folders: [...folders, ...lib.folders.filter((f) => !folders.some((x) => x.id === f.id))],
  })

/** タグのない項目の候補を、届いたものに置き換える。 */
export function withSuggestions(lib: Library, s: Record<string, Suggestion>) {
  return rebuilt(lib, { items: lib.items.map((i) => (s[i.id] === i.suggestion ? i : { ...i, suggestion: s[i.id] })) })
}

export function withChanged(
  lib: Library,
  items: Item[],
  removed: string[],
  folders = lib.folders,
  tagCovers = lib.tagCovers,
  pins = lib.pins,
) {
  const gone = new Set(removed)
  const next = new Map(items.map((i) => [i.id, i]))
  const kept = lib.items
    .filter((i) => !gone.has(i.id) || next.has(i.id))
    .map((i) => {
      const n = next.get(i.id)
      return n ? { ...n, suggestion: n.suggestion ?? i.suggestion } : i
    })
  const have = new Set(kept.map((i) => i.id))
  const all = [...kept, ...items.filter((i) => !have.has(i.id))]
  const ids = new Set(all.map((i) => i.id))
  return buildLibrary(
    all,
    folders,
    lib.today,
    tagCovers,
    pins.filter((id) => ids.has(id)),
    lib.formats,
  )
}

const DAY = 864e5

export const monthDay = (lib: Library, d: number) => {
  const t = new Date(lib.today.getTime() - d * DAY)
  return `${t.getMonth() + 1}/${t.getDate()}`
}

export const relDay = (lib: Library, d: number) =>
  d <= 0 ? '今日' : d === 1 ? '昨日' : d < 7 ? `${d} 日前` : monthDay(lib, d)

const startOfDay = (t: Date) => new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()

/** 更新が新しい順。日数が同じなら時刻で比べる */
/** いちばん新しく動かしたものの moved。大きな配列を Math.min に広げると溢れるので、順に見る。 */
export const newestMoved = (items: readonly Item[], none = Infinity) => {
  let m = none
  for (const it of items) if (it.moved < m) m = it.moved
  return m
}
export const newerFirst = (a: Item, b: Item) => a.moved - b.moved || (b.mtime ?? 0) - (a.mtime ?? 0)

function topN<T>(items: readonly T[], n: number, cmp: (a: T, b: T) => number): T[] {
  if (n <= 0 || !items.length) return []
  const out: T[] = []
  for (const it of items) {
    if (out.length === n && cmp(it, out[n - 1]) >= 0) continue
    let i = out.length
    while (i > 0 && cmp(it, out[i - 1]) < 0) i--
    out.splice(i, 0, it)
    if (out.length > n) out.pop()
  }
  return out
}

/** 表紙に向く順。サムネイルのある素材、これから作れる素材、ノート、サムネイルを作れない素材 */
const faceRank = (lib: Library, it: Item) =>
  it.note ? 2 : it.thumb ? 0 : lib.formats.get(it.ext)?.thumbnail && !it.thumbFailed ? 1 : 3

/** フォルダの束に重ねて見せる項目。表紙に向くものを先に、新しい順で 3 件まで */
export const facesIn = (lib: Library, items: readonly Item[]) =>
  topN(items, 3, (a, b) => faceRank(lib, a) - faceRank(lib, b) || newerFirst(a, b))

export const facesOf = (lib: Library, folderId: string) => facesIn(lib, lib.inFolder(folderId))

export const daysBefore = (today: Date, t: Date) => Math.max(0, Math.round((startOfDay(today) - startOfDay(t)) / DAY))

export function touchedLabel(today: Date, t: Date) {
  const d = daysBefore(today, t)
  if (d === 0) return `今日 ${`${t.getHours()}`.padStart(2, '0')}:${`${t.getMinutes()}`.padStart(2, '0')}`
  if (d === 1) return '昨日'
  if (d < 7) return `${d} 日前`
  const md = `${t.getMonth() + 1}/${t.getDate()}`
  return t.getFullYear() === today.getFullYear() ? md : `${t.getFullYear()}/${md}`
}

/** 音声のジャケット。音声のサムネイルは、波形から描いたものでなければジャケット */
export const jacketOf = (it: Item) => (it.customThumb ? it.jacketSrc : it.waveThumb ? undefined : it.thumb)

export type CardSize = 'L' | 'M' | 'S' | 'X'

export function thumbOf(it: Item, size: CardSize = 'M') {
  if (!it.note)
    return {
      src: it.thumb,
      id: it.id,
      fit: it.fit,
      ext: it.ext,
      failed: it.thumbFailed,
      mark: it.thumbMark,
      icon: it.thumbIcon,
      label: it.url ? hostOf(it.url) : undefined,
    }
  if (size === 'X') return { note: true, id: it.id, excerpt: it.name }
  const ex = it.excerpt ?? ''
  const lim = size === 'L' ? 140 : size === 'S' ? 0 : 46
  return {
    note: true,
    id: it.id,
    title: it.name,
    excerpt: lim ? ex.slice(0, lim) + (ex.length > lim ? '…' : '') : '',
  }
}

/** 表紙に使う順。ピン留めを先に、それぞれの中では更新が新しい順 */
export function coverOrder(lib: Library) {
  const pinned = new Set(lib.pins)
  return (a: Item, b: Item) => Number(pinned.has(b.id)) - Number(pinned.has(a.id)) || newerFirst(a, b)
}

export function coverOf(lib: Library, p: Folder, n: number) {
  const pinned = new Set(lib.pins)
  return topN(
    lib.inFolder(p.id),
    n,
    (a, b) =>
      Number(pinned.has(b.id)) - Number(pinned.has(a.id)) || Number(a.note) - Number(b.note) || newerFirst(a, b),
  )
}

export const coverTile = (it: Item) =>
  it.note ? { note: true, title: it.name, excerpt: it.excerpt ?? '' } : thumbOf(it)
