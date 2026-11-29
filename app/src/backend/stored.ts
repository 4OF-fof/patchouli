import {
  COVER_TYPES,
  type CoverPart,
  type Group,
  type Item,
  NOTE_RATIO,
  type Project,
  TAG_COVER_TYPES,
  type TagCoverPart,
  buildLibrary,
  daysBefore,
  frameRatio,
  touchedLabel,
} from '../model/library'
import type { Folder, FolderCover } from '../model/folder'
import { smartFoldersOf } from '../model/smartFolder'
import { isSiteIcon } from '../plugins/links'
import type { Fit, FormatInfo, Media } from '../plugins/types'
import type { Changed, LibraryState, Opened, Orphan, SavedTabs } from './types'

export interface StoredItem {
  id: string
  note: boolean
  name: string
  ext: string
  project: string | null
  group: string | null
  tags: string[]
  memo: string
  url?: string
  aliases?: string[]
  excerpt?: string
  links?: string[]
  mtime: number
  width?: number
  height?: number
  /** WASM の thumbnail が返した出し方。 */
  fit?: Fit
  media?: Media
  waveThumb?: boolean
  customThumb?: CustomThumb
  print?: string
}

export interface CustomThumb {
  width: number
  height: number
  jacket: boolean
  stamp: number
}

export interface StoredProject {
  id: string
  name: string
  cover: CoverPart[]
  mtime: number
  type?: string
}

export interface StoredFolder {
  id: string
  name: string
  type: string
  cover: FolderCover
  mtime: number
  assets: boolean
}

export interface StoredGroup {
  id: string
  name: string
  project: string | null
  parent: string | null
  mtime: number
}

/** スマートフォルダはファイルから読んだままなので、確かめてから使う */
export type StoredState = Partial<Omit<LibraryState, 'smartFolders'> & { smartFolders: unknown }>

export interface StoredLibrary<I extends StoredItem = StoredItem> {
  root: string
  /** ライブラリの ID と名前 */
  library?: { id: string; name: string }
  items: I[]
  projects: StoredProject[]
  folders: StoredFolder[]
  groups: StoredGroup[]
  state: StoredState
  tagCovers: Record<string, TagCoverPart[]>
  orphans: Orphan[]
  formats: FormatInfo[]
  problems: string[]
  tabs?: SavedTabs
}

export interface StoredChanged<I extends StoredItem = StoredItem> {
  items: I[]
  removed: string[]
  projects?: StoredProject[]
  folders?: StoredFolder[]
  groups?: StoredGroup[]
  state?: StoredState
  tagCovers?: Record<string, TagCoverPart[]>
  orphans?: Orphan[]
  problems: string[]
}

const hash = (s: string) => {
  let n = 0
  for (let i = 0; i < s.length; i++) n = (n * 31 + s.charCodeAt(i)) >>> 0
  return n
}

const hueOfName = (name: string) => hash(name) % 360

function ratioOf(s: StoredItem, formats: ReadonlyMap<string, FormatInfo>) {
  if (s.note) return NOTE_RATIO
  if (s.customThumb) return s.customThumb.width / s.customThumb.height
  const f = formats.get(s.ext)
  // サムネイルを作らない形式に残っている幅と高さは、以前のサムネイルのもの
  if (f?.thumbnail && s.width && s.height) return s.width / s.height
  return frameRatio(f)
}

export interface ItemUrls {
  src?: string
  thumb?: string
  jacket?: string
}

export function toItem(
  s: StoredItem,
  today: Date,
  formats: ReadonlyMap<string, FormatInfo>,
  urls: ItemUrls = {},
): Item {
  const h = hash(s.name)
  const base = s.project ? hueOfName(s.project) : 40
  return {
    id: s.id,
    note: s.note,
    name: s.name,
    project: s.project,
    group: s.group,
    tags: s.tags,
    moved: daysBefore(today, new Date(s.mtime)),
    mtime: s.mtime,
    hue: s.note ? base : (base + (h % 41) - 20 + 360) % 360,
    ratio: ratioOf(s, formats),
    ...(s.fit && { fit: s.fit }),
    ...(s.media && { media: s.media }),
    ...(s.print && { print: s.print }),
    ext: s.ext,
    memo: s.memo,
    ...(s.url && { url: s.url }),
    ...(s.excerpt && { excerpt: s.excerpt }),
    ...(s.links?.length && { links: s.links }),
    ...(s.aliases && { aliases: s.aliases }),
    ...(urls.src && { src: urls.src }),
    ...(urls.thumb && { thumb: urls.thumb }),
    ...(urls.thumb && s.waveThumb && { waveThumb: true }),
    ...(urls.thumb &&
      !s.customThumb &&
      formats.get(s.ext)?.link &&
      isSiteIcon(s.width, s.height) && { thumbIcon: true }),
    ...(s.customThumb && { customThumb: true }),
    ...(urls.jacket && { jacketSrc: urls.jacket }),
  }
}

/** プラグインのカードは、どのプラグインのどのカードかが書いてあるものだけを読む。 */
const known = (types: ReadonlySet<string>, c: CoverPart | TagCoverPart) =>
  types.has(c.type) && (c.type !== 'plugin' || (typeof c.plugin === 'string' && typeof c.card === 'string'))

export const toProject = (s: StoredProject, today: Date): Project => ({
  id: s.id,
  name: s.name,
  hue: hueOfName(s.name),
  touched: touchedLabel(today, new Date(s.mtime)),
  cover: s.cover.filter((c) => known(COVER_TYPES, c)),
  ...(s.type !== undefined && { type: s.type }),
})

export const toGroup = (s: StoredGroup, today: Date): Group => ({
  id: s.id,
  name: s.name,
  project: s.project,
  parent: s.parent,
  touched: touchedLabel(today, new Date(s.mtime)),
  mtime: s.mtime,
})

export const toFolder = (s: StoredFolder, today: Date): Folder => ({
  id: s.id,
  name: s.name,
  type: s.type,
  cover: s.cover,
  mtime: s.mtime,
  touched: touchedLabel(today, new Date(s.mtime)),
  assets: s.assets,
})

const toFolders = (s: StoredFolder[], today: Date) =>
  s.toSorted((a, b) => b.mtime - a.mtime).map((f) => toFolder(f, today))

// 並びにだけ書かれた知らない id は、中身のない種類として届くので外す
const toTagCovers = (s: Record<string, TagCoverPart[]>) =>
  new Map(Object.entries(s).map(([t, c]) => [t, c.filter((x) => known(TAG_COVER_TYPES, x))]))

export function toOpened<I extends StoredItem>(s: StoredLibrary<I>, today: Date, urlsOf: (it: I) => ItemUrls): Opened {
  const formats = new Map(s.formats.map((f) => [f.ext, f]))
  const items = s.items.map((i) => toItem(i, today, formats, urlsOf(i)))
  const projects = s.projects.toSorted((a, b) => b.mtime - a.mtime).map((p) => toProject(p, today))
  const covers = toTagCovers(s.tagCovers)
  const ids = new Set(items.map((i) => i.id))
  return {
    lib: buildLibrary(
      items,
      projects,
      today,
      covers,
      (s.state.pins ?? []).filter((id) => ids.has(id)),
      formats,
      s.groups.map((g) => toGroup(g, today)),
    ),
    folders: toFolders(s.folders, today),
    smartFolders: smartFoldersOf(s.state.smartFolders),
    tabs: s.tabs,
    orphans: s.orphans,
    location: s.root,
    libraryName: s.library?.name,
    problems: s.problems,
  }
}

const stateOf = ({ smartFolders, ...rest }: StoredState): Partial<LibraryState> => ({
  ...rest,
  ...(smartFolders !== undefined && { smartFolders: smartFoldersOf(smartFolders) }),
})

export const toChanged = <I extends StoredItem>(
  s: StoredChanged<I>,
  today: Date,
  formats: ReadonlyMap<string, FormatInfo>,
  urlsOf: (it: I) => ItemUrls,
): Changed => ({
  items: s.items.map((i) => toItem(i, today, formats, urlsOf(i))),
  removed: s.removed,
  ...(s.projects && {
    projects: s.projects.toSorted((a, b) => b.mtime - a.mtime).map((p) => toProject(p, today)),
  }),
  ...(s.folders && { folders: toFolders(s.folders, today) }),
  ...(s.groups && { groups: s.groups.map((g) => toGroup(g, today)) }),
  ...(s.state && { state: stateOf(s.state) }),
  ...(s.tagCovers && { tagCovers: toTagCovers(s.tagCovers) }),
  ...(s.orphans && { orphans: s.orphans }),
  problems: s.problems,
})
