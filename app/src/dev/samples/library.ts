import type { Folder } from '../../model/folder'
import { type Library, buildLibrary, touchedLabel } from '../../model/library'
import { BUILTIN_FORMATS } from '../../plugins/builtin'
import type { Media } from '../../plugins/types'
import { withBody } from '../notes'
import { type SpecFolder, TODAY, sampleSpec } from './spec'

export { TODAY } from './spec'

const spec = sampleSpec()
export const SIDEBAR_PINS = spec.sidebarPins
export const SMART_FOLDERS = spec.smartFolders

const MEDIA: readonly string[] = ['image', 'video', 'audio'] satisfies Media[]
const isMedia = (m: string): m is Media => MEDIA.includes(m)

const extensionFolder = (f: SpecFolder): Folder => {
  const mtime = TODAY.getTime() - f.moved * 864e5
  return {
    id: f.id,
    name: f.name,
    type: f.type,
    parent: null,
    hue: 40,
    mtime,
    touched: touchedLabel(TODAY, new Date(mtime)),
    assets: false,
    card: [],
    cover: f.cover,
  }
}

export function sampleLibrary(): Library {
  const s = sampleSpec()
  const items = s.items.map(({ media, body, ...i }) => {
    const it = { ...i, ...(isMedia(media) && { media, fit: 'center' as const }) }
    return it.note ? withBody(it, body ?? '') : it
  })
  const folders = [...s.folders, ...s.extensions.map(extensionFolder)]
  return buildLibrary(items, folders, TODAY, s.tagCovers, s.pins, BUILTIN_FORMATS)
}

/** ノートの ID → 本文 */
export const sampleBodies = () =>
  new Map(sampleSpec().items.flatMap((i) => (i.note ? [[i.id, i.body ?? ''] as const] : [])))
