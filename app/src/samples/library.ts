import { type Library, buildLibrary } from '../model/library'
import { BUILTIN_FORMATS } from '../plugins/builtin'
import type { Media } from '../plugins/types'
import { TODAY, sampleSpec } from './spec'

export { PINNED_PROJECTS, PINNED_TAGS, TODAY } from './spec'

const MEDIA: readonly string[] = ['image', 'video', 'audio'] satisfies Media[]
const isMedia = (m: string): m is Media => MEDIA.includes(m)

export function sampleLibrary(): Library {
  const s = sampleSpec()
  const items = s.items.map(({ media, ...i }) => ({ ...i, ...(isMedia(media) && { media, fit: 'center' as const }) }))
  return buildLibrary(items, s.projects, TODAY, s.tagCovers, s.pins, BUILTIN_FORMATS, s.groups)
}
