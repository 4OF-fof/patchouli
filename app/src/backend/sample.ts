import { entryId } from '../model/archive'
import { emptyNote, emptyProject } from '../model/library'
import { PINNED_PROJECTS, PINNED_TAGS, sampleLibrary } from '../samples/library'
import { BUILTIN_NOTES, builtinReport } from '../plugins/builtin'
import { NO_OPS } from '../plugins/ops'
import type { Media } from '../plugins/types'
import { sampleSpec } from '../samples/spec'
import type { SettingValue } from '../../plugins/sdk'
import type { Backend } from './types'

const MEDIA: readonly Media[] = ['image', 'video', 'audio']

export function sampleBackend(): Backend {
  let n = 0
  const lib = sampleLibrary()
  const imported = new Map<string, Media | undefined>()
  const data = new Map<string, string>()
  const settings = new Map<string, Record<string, SettingValue>>()
  const specs = new Map(sampleSpec().items.map((i) => [i.id, i]))
  const byName = new Map(lib.items.map((i) => [i.name, i]))
  const filesIn = (id: string) => specs.get(id)?.archive ?? {}
  const inner = (id: string, path: string) => {
    const f = filesIn(id)[path]
    return typeof f === 'object' ? byName.get(f.item) : undefined
  }
  return {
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
      return { lib, pinnedProjects: PINNED_PROJECTS, pinnedTags: PINNED_TAGS, problems: [] }
    },
    async saveItem() {
      return undefined
    },
    async moveItem() {
      return undefined
    },
    async renameItem() {
      return undefined
    },
    async deleteItem() {},
    async saveState() {},
    async createNote(name, place) {
      return emptyNote(`new-${++n}`, name, place)
    },
    async importData(file, place) {
      const dot = file.name.lastIndexOf('.')
      const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : ''
      const src = URL.createObjectURL(file)
      const id = `import-${++n}`
      const media = MEDIA.find((m) => file.type.startsWith(`${m}/`))
      imported.set(id, media)
      return {
        ...emptyNote(id, dot > 0 ? file.name.slice(0, dot) : file.name, place),
        note: false,
        ext,
        body: undefined,
        aliases: undefined,
        src,
        thumb: media === 'image' ? src : undefined,
        media,
      }
    },
    async createProject(name) {
      return emptyProject(name)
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
