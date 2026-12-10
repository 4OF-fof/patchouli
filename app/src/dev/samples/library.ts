import { type Item, type Library, buildLibrary } from '../../model/library'
import { BUILTIN_FORMATS } from '../../plugins/builtin'
import type { Media } from '../../plugins/types'
import { withBody } from '../notes'
import { type SpecFolderItem, TODAY, sampleSpec } from './spec'

export { TODAY } from './spec'

const spec = sampleSpec()
export const SIDEBAR_PINS = spec.sidebarPins
export const SMART_FOLDERS = spec.smartFolders

const MEDIA: readonly string[] = ['image', 'video', 'audio'] satisfies Media[]
const isMedia = (m: string): m is Media => MEDIA.includes(m)

const folderItem = (f: SpecFolderItem): Item => ({
  id: f.id,
  note: false,
  name: f.name,
  folder: null,
  tags: [],
  moved: f.moved,
  mtime: TODAY.getTime() - f.moved * 864e5,
  hue: 40,
  ratio: 1,
  ext: f.type,
  memo: '',
})

export function sampleLibrary(): Library {
  const s = sampleSpec()
  const items = s.items.map(({ media, body, ...i }) => {
    const it = { ...i, ...(isMedia(media) && { media, fit: 'center' as const }) }
    return it.note ? withBody(it, body ?? '') : it
  })
  return buildLibrary(
    [...items, ...s.folderItems.map(folderItem)],
    s.folders,
    TODAY,
    s.tagCovers,
    s.pins,
    BUILTIN_FORMATS,
  )
}

/** ノートの ID → 本文 */
export const sampleBodies = () =>
  new Map(sampleSpec().items.flatMap((i) => (i.note ? [[i.id, i.body ?? ''] as const] : [])))
