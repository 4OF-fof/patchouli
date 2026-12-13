import { entryId } from '../model/archive'
import { type Item, type Library, buildLibrary, emptyFolder, emptyNote } from '../model/library'
import { searchSample, withBody } from './notes'
import { SIDEBAR_PINS, SMART_FOLDERS, sampleBodies, sampleLibrary } from './samples/library'
import type { Media } from '../model/format'
import { sampleSpec } from './samples/spec'
import type { Backend, Deleted, ListDiff, Trashed } from '../backend/types'

const MEDIA: readonly Media[] = ['image', 'video', 'audio']

const applied = (list: string[], d: ListDiff) => [
  ...list.filter((x) => !d.remove?.includes(x)),
  ...(d.add ?? []).filter((x) => !list.includes(x)),
]

/** 開発時に Tauri の外で開く見本。書き換えは覚えておくだけで、ファイルには書かない。 */
export function sampleBackend(): Backend {
  let n = 0
  const lib = sampleLibrary()
  const bodies = sampleBodies()
  // 検索は画面の書き換えを反映したもので行う
  const items = new Map(lib.items.map((i) => [i.id, i]))
  let now: Library | undefined = lib
  const current = () =>
    (now ??= buildLibrary([...items.values()], lib.folders, lib.today, lib.tagCovers, lib.pins, lib.formats))
  const put = (it: Item) => {
    items.set(it.id, it)
    now = undefined
    return it
  }
  const change = (id: string, f: (it: Item) => Item) => {
    const it = items.get(id)
    return it && put(f(it))
  }
  const trashed = new Map<string, Trashed>()
  const trashWatchers = new Set<(list: Trashed[]) => void>()
  const trashList = () => [...trashed.values()].toSorted((a, b) => b.at.getTime() - a.at.getTime())
  const trashChanged = () => {
    for (const fn of trashWatchers) fn(trashList())
  }
  const imported = new Map<string, Media | undefined>()
  const spec = sampleSpec()
  const specs = new Map(spec.items.map((i) => [i.id, i]))
  const byName = new Map(lib.items.map((i) => [i.name, i]))
  const filesIn = (id: string) => specs.get(id)?.archive ?? {}
  const inner = (id: string, path: string) => {
    const f = filesIn(id)[path]
    return typeof f === 'object' ? byName.get(f.item) : undefined
  }
  return {
    folderInside: async (id) => {
      const mtime = lib.byId.get(id)?.mtime ?? 0
      const files = spec.folderItems.find((x) => x.id === id)?.files ?? {}
      return {
        files: Object.entries(files).map(([path, v]) => ({
          path,
          size: typeof v === 'string' ? new Blob([v]).size : path.length * 73_000,
          mtime,
        })),
        url: (path) => {
          const v = files[path]
          return (typeof v === 'object' && byName.get(v.item)?.src) || ''
        },
      }
    },
    archive: {
      entries: async (id) =>
        Object.entries(filesIn(id)).map(([path, f]) => ({
          path,
          size: typeof f === 'string' ? new Blob([f]).size : path.length * 73_000,
          encrypted: false,
        })),
      extract: async (id, path) => {
        const entry = entryId(id, path)
        const it = inner(id, path)
        if (it) imported.set(entry, it.media)
        return { id: entry, url: it?.src ?? '' }
      },
      thumbs: async (id, paths, onThumb) => {
        for (const path of paths) {
          const it = inner(id, path)
          if (it?.thumb)
            onThumb({
              path,
              url: it.thumb,
              width: Math.round(it.ratio * 1000),
              height: 1000,
              fit: it.fit,
              media: it.media,
            })
        }
      },
      waveform: async () => null,
      text: async (id, path) => {
        const f = filesIn(id)[path]
        return typeof f === 'string' ? f : ''
      },
    },
    async open() {
      return {
        lib,
        smartFolders: SMART_FOLDERS,
        tabs: { tabs: [], current: 0, pins: SIDEBAR_PINS },
        problems: [],
      }
    },
    async saveItem(id, patch) {
      change(id, (old) => ({
        ...old,
        ...(patch.tags && { tags: applied(old.tags, patch.tags) }),
        ...(patch.aliases && { aliases: applied(old.aliases ?? [], patch.aliases) }),
        ...(patch.memo !== undefined && { memo: patch.memo }),
        ...(patch.url !== undefined && { url: patch.url || undefined }),
      }))
      return { external: false }
    },
    noteBody: async (id) => bodies.get(id) ?? '',
    async syncNote(id, _base, body) {
      bodies.set(id, body)
      return { body, changes: [], item: change(id, (old) => withBody(old, body)) }
    },
    search: async (query, chips) => searchSample(current(), (id) => bodies.get(id) ?? '', query, chips),
    async moveItem(id, place) {
      change(id, (it) => ({ ...it, ...place }))
      return undefined
    },
    async renameItem(id, name) {
      change(id, (it) => ({ ...it, name }))
      return undefined
    },
    async deleteItems(ids) {
      const done = ids.map((id): Deleted => {
        const it = items.get(id)
        if (!it) return { id, error: `ID「${id}」の項目が見つかりません` }
        items.delete(id)
        let key = it.name
        for (let i = 2; trashed.has(key); i++) key = `${it.name} ${i}`
        const place = it.folder
          ? lib
              .folderPath(it.folder)
              .map((f) => f.name)
              .join('/')
          : ''
        trashed.set(key, { key, item: it, place, at: new Date() })
        return { id, key }
      })
      now = undefined
      trashChanged()
      return done
    },
    trash: {
      watch(fn) {
        trashWatchers.add(fn)
        queueMicrotask(() => trashWatchers.has(fn) && fn(trashList()))
        return () => void trashWatchers.delete(fn)
      },
      async restore(keys) {
        const back = keys.flatMap((k) => trashed.get(k) ?? [])
        for (const k of keys) trashed.delete(k)
        trashChanged()
        return back.map((t) => put(t.item))
      },
      async purge(keys) {
        for (const k of keys ?? [...trashed.keys()]) trashed.delete(k)
        trashChanged()
      },
    },
    async saveState() {},
    async createNote(name, place) {
      bodies.set(`new-${++n}`, '')
      return put(emptyNote(`new-${n}`, name, place))
    },
    async importData(file, place) {
      const dot = file.name.lastIndexOf('.')
      const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : ''
      const src = URL.createObjectURL(file)
      const id = `import-${++n}`
      const media = MEDIA.find((m) => file.type.startsWith(`${m}/`))
      imported.set(id, media)
      return put({
        ...emptyNote(id, dot > 0 ? file.name.slice(0, dot) : file.name, place),
        note: false,
        ext,
        aliases: undefined,
        src,
        thumb: media === 'image' ? src : undefined,
        media,
      })
    },
    async createFolder(name, place) {
      return emptyFolder(`folder-${++n}`, name, place)
    },
    async renameFolder() {},
    async deleteFolder() {},
    async saveTagCover() {},
    async renameTag() {},
    async deleteTagCover() {},
    onThumbnail: () => () => {},
    async itemView(id) {
      const media = lib.byId.get(id)?.media ?? imported.get(id)
      return media ? { kind: media } : null
    },
  }
}
