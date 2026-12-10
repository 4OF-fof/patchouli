import { createEffect, createMemo, createProjection, mapArray, untrack } from 'solid-js'
import type { LibraryItem, OpRef } from '../../plugins/sdk'
import type { Item, Library } from '../model/library'

/** フォルダの ID を { id, name, path } にする。 */
export const folderRef = (lib: Library, id: string | null): OpRef | null => {
  const f = id === null ? undefined : lib.folderBy.get(id)
  return f ? { id: f.id, name: f.name, path: lib.placeName({ folder: f.id }) ?? f.name } : null
}

/** 画面のプラグインに渡す形。 */
const libraryItemOf = (it: Item, lib: Library, pinned: boolean): LibraryItem => ({
  id: it.id,
  note: it.note,
  name: it.name,
  ext: it.ext,
  folder: folderRef(lib, it.folder),
  tags: [...it.tags],
  ...(it.excerpt && { excerpt: it.excerpt }),
  ...(it.links && { links: [...it.links] }),
  meta: { memo: it.memo, ...(it.url && { url: it.url }) },
  ...(it.mtime !== undefined && { mtime: it.mtime }),
  pinned,
  ratio: it.ratio,
  ...(it.thumb && { thumb: it.thumb }),
  ...(it.src && { url: it.src }),
})

const sameJson = <T>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b)
const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i])
const frozen = <T>(x: T): T => {
  if (x && typeof x === 'object') {
    for (const v of Object.values(x)) frozen(v)
    Object.freeze(x)
  }
  return x
}

/**
 * プラグインに渡す項目の一覧。lib は画面が読む形（libraryView.ts）を渡す。
 * 項目ごとに作って持ち、中身が変わった項目だけを新しいオブジェクトにする。一覧が変わると onChange のリスナーを呼ぶ。
 * 項目はプラグインのあいだで同じオブジェクトを渡すので凍結する。
 */
export function createPluginItems(lib: Library) {
  // ピンを変えたとき、その項目だけを作り直す
  const pinned = createProjection<Partial<Record<string, true>>>((draft) => {
    const next = new Set(lib.pins)
    for (const id of Object.keys(draft)) if (!next.has(id)) delete draft[id]
    for (const id of next) draft[id] = true
  }, {})
  const rows = mapArray(
    () => lib.items,
    (it) => ({
      id: untrack(() => it.id),
      get: createMemo(() => frozen(libraryItemOf(it, lib, !!pinned[it.id])), { equals: sameJson }),
    }),
  )
  const all = createMemo(() => rows().map((r) => r.get()), { equals: sameList })
  // ID の表は項目の増減でだけ作り直し、引いた所はその項目が変わったときだけ計算し直す
  const byId = createMemo(() => new Map(rows().map((r) => [r.id, r.get])))
  const subs = new Set<() => void>()
  createEffect(
    all,
    () => {
      for (const fn of subs) fn()
    },
    { defer: true },
  )
  return {
    all,
    find: (id: string) => byId().get(id)?.(),
    onChange: (fn: () => void) => {
      subs.add(fn)
      return () => void subs.delete(fn)
    },
  }
}

export type PluginItems = ReturnType<typeof createPluginItems>
