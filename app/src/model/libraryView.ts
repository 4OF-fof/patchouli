/*
 * 画面が読むライブラリ。書き込みは値（Library）を作り直して元の signal に置き、ここでは項目とフォルダを ID ごとに突き合わせて変わった所だけを当てる。
 * 項目とフォルダは変わっても同じオブジェクトのままで、読む所は読んだ値が変わったときだけ計算し直す。
 */
import { type Accessor, createMemo, createProjection, getOwner, runWithOwner } from 'solid-js'
import { type Library, libraryOf } from './library'

const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x, i) => x === b[i])

export function createLibraryView(source: Accessor<Library>): Library {
  const s = createProjection(
    () => {
      const l = source()
      return {
        today: l.today,
        items: l.items,
        folders: l.folders,
        tagCovers: l.tagCovers,
        pins: l.pins,
        formats: l.formats,
      }
    },
    null,
    { key: 'id' },
  )
  const owner = getOwner()
  // 引くものは初めて読んだときに作り、元が変わるまで持つ。lazy の memo は購読がなくなるたびに捨てるため使わない
  const cache = <T>(make: () => T, equals?: (a: T, b: T) => boolean) => {
    let memo: Accessor<T> | undefined
    return () => (memo ??= runWithOwner(owner, () => createMemo(make, equals && { equals })))()
  }
  // 並びは、項目が増えた・減った・並びが変わったときだけ変える
  const items = cache(() => [...s.items], sameList)
  const folders = cache(() => [...s.folders], sameList)
  const pins = cache(() => [...s.pins], sameList)
  return libraryOf(
    { today: () => s.today, items, folders, tagCovers: () => s.tagCovers, pins, formats: () => s.formats },
    cache,
  )
}
