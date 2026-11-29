import type { LibraryItem, OpRef } from '../../plugins/sdk'
import type { Item, Library } from '../model/library'

/** プロジェクトを { id, name } にする。プラグインはプロジェクトを ID で指す。 */
export const projectRef = (lib: Library, name: string | null): OpRef | null => {
  const p = name === null ? undefined : lib.projectBy.get(name)
  return p ? { id: p.id, name: p.name } : null
}

/** 画面のプラグインに渡す形。 */
export const libraryItemOf = (it: Item, lib: Library, pins: ReadonlySet<string>): LibraryItem => {
  const group = it.group === null ? undefined : lib.groupBy.get(it.group)
  return {
    id: it.id,
    note: it.note,
    name: it.name,
    ext: it.ext,
    project: projectRef(lib, it.project),
    group: group ? { id: group.id, name: group.name } : null,
    tags: it.tags,
    ...(it.excerpt && { excerpt: it.excerpt }),
    ...(it.links && { links: it.links }),
    meta: { memo: it.memo, ...(it.url && { url: it.url }) },
    ...(it.mtime !== undefined && { mtime: it.mtime }),
    pinned: pins.has(it.id),
    ratio: it.ratio,
    ...(it.thumb && { thumb: it.thumb }),
    ...(it.src && { url: it.src }),
  }
}
