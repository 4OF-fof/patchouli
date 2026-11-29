import { entryId } from '../model/archive'
import { type Item, type Library, buildLibrary, emptyNote, emptyProject, touchedLabel } from '../model/library'
import { searchSample, withBody } from './notes'
import { SIDEBAR_PINS, SMART_FOLDERS, TODAY, sampleBodies, sampleLibrary } from './samples/library'
import { BUILTIN_NOTES, builtinReport } from '../plugins/builtin'
import { NO_OPS } from '../plugins/ops'
import type { Media } from '../plugins/types'
import { sampleSpec } from './samples/spec'
import type { SettingValue } from '../../plugins/sdk'
import type { Backend, ListDiff } from '../backend/types'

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
    (now ??= buildLibrary(
      [...items.values()],
      lib.projects,
      lib.today,
      lib.tagCovers,
      lib.pins,
      lib.formats,
      lib.groups,
    ))
  const put = (it: Item) => {
    items.set(it.id, it)
    now = undefined
    return it
  }
  const change = (id: string, f: (it: Item) => Item) => {
    const it = items.get(id)
    return it && put(f(it))
  }
  const imported = new Map<string, Media | undefined>()
  const data = new Map<string, string>()
  const settings = new Map<string, Record<string, SettingValue>>()
  const spec = sampleSpec()
  const specs = new Map(spec.items.map((i) => [i.id, i]))
  const byName = new Map(lib.items.map((i) => [i.name, i]))
  const filesIn = (id: string) => specs.get(id)?.archive ?? {}
  const inner = (id: string, path: string) => {
    const f = filesIn(id)[path]
    return typeof f === 'object' ? byName.get(f.item) : undefined
  }
  const folders = [
    ...spec.folders.map((f) => {
      const mtime = TODAY.getTime() - f.moved * 864e5
      return {
        id: f.id,
        name: f.name,
        type: f.type,
        cover: f.cover,
        mtime,
        touched: touchedLabel(TODAY, new Date(mtime)),
        assets: false,
      }
    }),
    ...spec.projects.flatMap((p) =>
      p.type === undefined
        ? []
        : [
            {
              id: p.id,
              name: p.name,
              type: p.type,
              cover: {},
              mtime: TODAY.getTime(),
              touched: p.touched,
              assets: true,
            },
          ],
    ),
  ]
  return {
    folders: {
      create: async (_, name) => ({ id: `folder-${++n}`, name, assets: false }),
      rename: async () => {},
      delete: async () => {},
      files: async (id) => {
        const mtime = folders.find((x) => x.id === id)?.mtime ?? 0
        return Object.entries(spec.folders.find((x) => x.id === id)?.files ?? {}).map(([path, v]) => ({
          path,
          size: typeof v === 'string' ? new Blob([v]).size : path.length * 73_000,
          mtime,
        }))
      },
      url: (name, path) => {
        const v = spec.folders.find((x) => x.name === name)?.files[path]
        return (typeof v === 'object' && byName.get(v.item)?.src) || ''
      },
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
        folders,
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
    async deleteItem(id) {
      items.delete(id)
      now = undefined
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
    async createProject(name) {
      return emptyProject(`project-${++n}`, name)
    },
    async createGroup(name, place) {
      const id = `group-${++n}`
      return { id, name, project: place.project, parent: place.group, touched: '今日', mtime: Date.now() }
    },
    async saveProject() {},
    async renameProject() {},
    async deleteProject() {},
    async saveTagCover() {},
    async renameTag() {},
    async deleteTagCover() {},
    onThumbnail: () => () => {},
    plugins: async () => builtinReport(),
    notes: () => BUILTIN_NOTES,
    ownApi: (plugin) => ({
      ...NO_OPS,
      settings: async () => ({ ...settings.get(plugin) }),
      setSetting: async (key, value) => void settings.set(plugin, { ...settings.get(plugin), [key]: value }),
      getData: async (key) =>
        data.get(`${plugin}
${key}`),
      setData: async (key, value) => {
        if (value === undefined)
          data.delete(`${plugin}
${key}`)
        else
          data.set(
            `${plugin}
${key}`,
            value,
          )
      },
    }),
    async itemView(id) {
      const media = lib.byId.get(id)?.media ?? imported.get(id)
      return media ? { kind: media } : null
    },
  }
}
