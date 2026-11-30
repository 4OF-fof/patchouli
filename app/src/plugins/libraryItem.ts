import type { LibraryItem, OpRef } from '../../plugins/sdk'
import type { Item, Library } from '../model/library'

/** フォルダの ID を { id, name, path } にする。 */
export const folderRef = (lib: Library, id: string | null): OpRef | null => {
  const f = id === null ? undefined : lib.folderBy.get(id)
  return f ? { id: f.id, name: f.name, path: lib.placeName({ folder: f.id }) ?? f.name } : null
}

/** 画面のプラグインに渡す形。 */
export const libraryItemOf = (it: Item, lib: Library, pins: ReadonlySet<string>): LibraryItem => ({
  id: it.id,
  note: it.note,
  name: it.name,
  ext: it.ext,
  folder: folderRef(lib, it.folder),
  tags: it.tags,
  ...(it.excerpt && { excerpt: it.excerpt }),
  ...(it.links && { links: it.links }),
  meta: { memo: it.memo, ...(it.url && { url: it.url }) },
  ...(it.mtime !== undefined && { mtime: it.mtime }),
  pinned: pins.has(it.id),
  ratio: it.ratio,
  ...(it.thumb && { thumb: it.thumb }),
  ...(it.src && { url: it.src }),
})
