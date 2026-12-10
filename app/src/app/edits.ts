import { type Accessor, type Setter, createEffect, createSignal, onSettled } from 'solid-js'
import type { Backend, ItemPatch, ListDiff, Orphan } from '../backend'
import type { Selection } from './selection'
import type { ToastInit, ToastLevel } from '@patchouli/ui'
import { flush } from '../model/persist'
import {
  type Item,
  type Library,
  type Place as ItemPlace,
  ROOT,
  type Synced,
  type TagCoverPart,
  emptyFolder,
  hasTag,
  newNoteName,
  placeOf,
  retag,
  samePlace,
  tagClash,
  tagsUsed,
  withChanged,
  withFolder,
  withItem,
  withRenamedFolder,
  withRenamedTag,
  withTagCover,
  withToggledPin,
  withoutFolder,
} from '../model/library'
import { resolvePath } from '../shell/places/places'
import { type Condition, pruned, withValues } from '../model/condition'
import { type SmartFolder, newSmartFolderId, newSmartFolderName } from '../model/smartFolder'
import type { OpenIn } from '../shell/tabs/newTab'
import { messageOf, namesOf } from './notice'
import type { View } from './view'

/** 続けて書いた結果を画面に反映する間隔（ms）。 */
const RESULT_SHOW_MS = 150

/** 分類の確認で 1 項目に下した判断。 */
export interface TidyDecision {
  tags: string[]
  /** 選ばなかった候補 */
  rejected: string[]
  /** 移動先。フォルダを変えないときはなし */
  place?: ItemPlace
}

export interface EditsDeps {
  backend: Backend
  lib: Accessor<Library>
  /** ライブラリの値。作り直したものを setLib に渡す */
  value: Accessor<Library>
  setLib: Setter<Library>
  smartFolders: Accessor<SmartFolder[]>
  setSmartFolders: (f: SmartFolder[]) => void
  saveState: () => void
  selection: Selection
  /** タブ・行き先・ピンの段と進む先を書き換える。 */
  eachView: (f: (v: View) => View) => void
  go: (v: View, o?: OpenIn) => void
  orphans?: Orphan[]
  persist: (job: () => Promise<void>) => void
  notify: (message: string, level: ToastLevel, more?: Pick<ToastInit, 'icon' | 'action' | 'onExpire'>) => void
  fail: (e: unknown) => void
  failLoad: (e: unknown) => void
}

/** 項目 1 つの書き換え。画面に change を出してから run で書き、書けなかったら undo で元に戻す */
interface FileChange {
  id: string
  change: Partial<Item>
  undo: Partial<Item>
  /** 書く前に項目がほかの結果に替わったとき、その項目に重ねるもの。省くと change */
  rebase?: (it: Item) => Partial<Item>
  /** 項目を返すと、それに替える */
  run: () => Promise<Item | undefined>
}

const edited = (list: readonly string[], d: ListDiff) => [
  ...new Set([...list.filter((x) => !d.remove?.includes(x)), ...(d.add ?? [])]),
]

/** before から now までに変わった値。 */
const changedFrom = (before: Item, now: Item): Partial<Item> => {
  if (before === now) return {}
  const old = new Map<string, unknown>(Object.entries(before))
  const cur = new Map<string, unknown>(Object.entries(now))
  const keys = [...new Set([...old.keys(), ...cur.keys()])].filter((k) => old.get(k) !== cur.get(k))
  return Object.fromEntries(keys.map((k) => [k, cur.get(k)]))
}

/** 項目・タグ・フォルダを変える操作。先に画面を変え、書けなかったら元に戻す。 */
export function createEdits(d: EditsDeps) {
  const { backend, lib, value, setLib, smartFolders, setSmartFolders, saveState } = d
  const { selection, eachView, go, persist, notify, fail, failLoad } = d
  // 1 件ごとにライブラリを作り直すと件数が多いときに重いので、画面はまとめて変える。
  // 同じ操作の中で先に変えたものを消さないよう、まだ反映されていない変更に重ねる
  const put = (list: Pick<FileChange, 'id' | 'change'>[]) =>
    setLib((l) => {
      const next = new Map<string, Item>()
      for (const { id, change } of list) {
        const now = next.get(id) ?? l.byId.get(id)
        if (now) next.set(id, { ...now, ...change })
      }
      return next.size ? withChanged(l, [...next.values()], []) : l
    })
  /** 書くのを待っている変更。項目ごとに頼んだ順 */
  type WaitingChange = Pick<FileChange, 'id' | 'change' | 'rebase'>
  const waiting = new Map<string, WaitingChange[]>()
  const hold = (c: WaitingChange) => {
    waiting.set(c.id, [...(waiting.get(c.id) ?? []), c])
    return () => {
      const rest = waiting.get(c.id)?.filter((x) => x !== c)
      if (rest?.length) waiting.set(c.id, rest)
      else waiting.delete(c.id)
    }
  }
  // 1 件ごとにライブラリを作り直すと件数が多いときに重いので、書いた結果は一定の間隔でまとめて反映する。
  // 結果には書くのを待っている変更と、受け取ったあとに届いたもの（サムネイルなど）が入っていないので重ね、
  // 画面から消した項目は戻さない
  const createResults = () => {
    let list: { it: Item; seen: Item }[] = []
    let shown = performance.now()
    const show = () => {
      const done = list
      list = []
      shown = performance.now()
      if (!done.length) return
      setLib((l) => {
        const next = new Map<string, Item>()
        for (const { it, seen } of done) {
          const now = l.byId.get(it.id)
          if (!now) continue
          const pending = waiting.get(it.id) ?? []
          const pendingKeys = new Set(pending.flatMap((c) => Object.keys(c.change)))
          const diff = Object.fromEntries(Object.entries(changedFrom(seen, now)).filter(([k]) => !pendingKeys.has(k)))
          const base = { ...it, ...diff }
          const left = pending.reduce((x, c) => ({ ...x, ...(c.rebase?.(x) ?? c.change) }), base)
          next.set(it.id, left)
        }
        return next.size ? withChanged(l, [...next.values()], []) : l
      })
    }
    const add = (it: Item) => {
      const seen = value().byId.get(it.id)
      if (seen) list.push({ it, seen })
      if (performance.now() - shown >= RESULT_SHOW_MS) show()
    }
    return { add, show }
  }
  const write = (c: FileChange, results: ReturnType<typeof createResults>) => {
    const settle = hold(c)
    persist(async () => {
      try {
        const done = await c.run().finally(settle)
        if (done) results.add(done)
      } catch (e) {
        put([{ id: c.id, change: c.undo }])
        throw e
      }
    })
  }
  const changeFiles = (list: FileChange[]) => {
    const results = createResults()
    put(list)
    for (const c of list) write(c, results)
    persist(async () => results.show())
  }
  // 文章が外で変わっていて書かなかったときは、読み直したものに替える
  const editOf = (it: Item, change: Partial<Item>, patch: ItemPatch): FileChange => {
    const old = new Map(Object.entries(it))
    return {
      id: it.id,
      change,
      undo: Object.fromEntries(Object.keys(change).map((k) => [k, old.get(k)])),
      rebase: (now) => ({
        ...change,
        ...(patch.tags && { tags: edited(now.tags, patch.tags) }),
        ...(patch.aliases && { aliases: edited(now.aliases ?? [], patch.aliases) }),
      }),
      run: async () => {
        const r = await backend.saveItem(it.id, patch)
        if (!r.external) return undefined
        notify('外部で変更されたため再読み込みしました', 'info')
        return r.item
      },
    }
  }
  const moveOf = (it: Item, to: ItemPlace): FileChange => ({
    id: it.id,
    change: { ...to },
    undo: placeOf(it),
    run: () => backend.moveItem(it.id, to),
  })
  const editItem = (id: string, change: Partial<Item>, patch: ItemPatch) => {
    const it = value().byId.get(id)
    if (it) changeFiles([editOf(it, change, patch)])
  }
  const [recentTags, setRecentTags] = createSignal<string[]>([])
  onSettled(() => void backend.tagHistory?.().then(setRecentTags, failLoad))

  const tagItems = (ids: string[], tag: string, on: boolean) => {
    const its = ids.flatMap((id) => value().byId.get(id) ?? []).filter((it) => it.tags.includes(tag) !== on)
    if (!its.length) return
    if (on) {
      const next = [tag, ...recentTags().filter((t) => t !== tag)].slice(0, 8)
      setRecentTags(next)
      persist(async () => backend.saveTagHistory?.(next))
    }
    changeFiles(
      its.map((it) =>
        editOf(
          it,
          { tags: on ? [...it.tags, tag] : it.tags.filter((t) => t !== tag) },
          { tags: on ? { add: [tag] } : { remove: [tag] } },
        ),
      ),
    )
  }
  const tagItem = (id: string, tag: string, on: boolean) => tagItems([id], tag, on)
  const setAliases = (id: string, aliases: string[]) => {
    const old = value().byId.get(id)?.aliases ?? []
    editItem(
      id,
      { aliases },
      { aliases: { add: aliases.filter((a) => !old.includes(a)), remove: old.filter((a) => !aliases.includes(a)) } },
    )
  }
  const moveItem = (id: string, to: ItemPlace) => {
    const it = value().byId.get(id)
    if (it && !samePlace(it, to)) changeFiles([moveOf(it, to)])
  }
  /** 1 件ずつ動かし、動かせなかったものは元の場所に戻して返す。 */
  const relocate = async (moves: { it: Item; to: ItemPlace; settle: () => void }[]) => {
    const failed: Item[] = []
    const results = createResults()
    for (const { it, to, settle } of moves) {
      try {
        const done = await backend.moveItem(it.id, to).finally(settle)
        if (done) results.add(done)
      } catch {
        const now = value().byId.get(it.id)
        if (now) results.add({ ...now, ...placeOf(it) })
        failed.push(it)
      }
    }
    results.show()
    return failed
  }
  /** 動かす前の項目を受け取り、元の場所へ戻す。 */
  const moveBack = (before: Item[]) => {
    const moves = before.flatMap((b) => {
      const now = value().byId.get(b.id)
      return now && !samePlace(now, b) ? [{ it: now, to: placeOf(b) }] : []
    })
    if (!moves.length) return
    setLib(
      withChanged(
        value(),
        moves.map(({ it, to }) => ({ ...it, ...to })),
        [],
      ),
    )
    const held = moves.map((m) => ({ ...m, settle: hold({ id: m.it.id, change: { ...m.to } }) }))
    persist(async () => {
      const failed = await relocate(held)
      if (failed.length) notify(`${namesOf(failed)}は、同じ名前のファイルが存在するため元に戻せませんでした`, 'error')
    })
  }
  /** 2 件以上なら結果を知らせる。undo なら 1 件でも知らせ、通知に「元に戻す」を付ける */
  const moveItems = (ids: string[], to: ItemPlace, o: { undo?: boolean } = {}) => {
    const its = ids.flatMap((id) => value().byId.get(id) ?? []).filter((it) => !samePlace(it, to))
    const [first] = its
    if (!first) return
    if (its.length === 1 && !o.undo) {
      moveItem(first.id, to)
      return
    }
    setLib(
      withChanged(
        value(),
        its.map((it) => ({ ...it, ...to })),
        [],
      ),
    )
    if (its.some((it) => selection.has(it.id))) selection.clear()
    const held = its.map((it) => ({ it, to, settle: hold({ id: it.id, change: { ...to } }) }))
    persist(async () => {
      const failed = await relocate(held)
      const moved = its.filter((it) => !failed.includes(it))
      const place = `「${value().placeName(to) ?? 'フォルダなし'}」へ`
      const [one] = moved
      const what = one && moved.length === 1 ? `「${one.name}」を` : `${moved.length} 件を`
      if (failed.length)
        notify(
          `${moved.length ? `${what}${place}移動しました。` : ''}${namesOf(failed)}は、同じ名前のファイルが存在するため移動できませんでした`,
          'error',
        )
      else
        notify(
          `${what}${place}移動しました`,
          'success',
          o.undo ? { action: { label: '元に戻す', run: () => moveBack(moved) } } : undefined,
        )
    })
  }
  const decisions = backend.tagDecisions
  const approveTagsMany = (list: { id: string; decision: TidyDecision }[]) => {
    const all = list.flatMap(({ id, decision }) => {
      const it = value().byId.get(id)
      if (!it) return []
      const { tags, rejected, place } = decision
      const add = tags.filter((t) => !it.tags.includes(t))
      const changes: FileChange[] = []
      if (add.length) changes.push(editOf(it, { tags: [...it.tags, ...add] }, { tags: { add } }))
      if (place && !samePlace(it, place)) changes.push(moveOf(it, place))
      return [{ id, tags, rejected, changes }]
    })
    const results = createResults()
    put(all.flatMap((x) => x.changes))
    for (const { id, tags, rejected, changes } of all) {
      for (const c of changes) write(c, results)
      if (decisions) persist(() => decisions.record(id, tags, rejected))
    }
    persist(async () => results.show())
  }
  /** 戻り値は、承認する前のタグと場所に戻す処理。 */
  const approveTags = (id: string, decision: TidyDecision) => {
    const before = value().byId.get(id)
    if (!before) return () => {}
    approveTagsMany([{ id, decision }])
    return () => {
      const it = value().byId.get(id)
      if (!it) return
      const remove = it.tags.filter((t) => !before.tags.includes(t))
      if (remove.length) editItem(id, { tags: before.tags }, { tags: { remove } })
      moveItem(id, placeOf(before))
      if (decisions) persist(() => decisions.undo(id))
    }
  }
  const renameItem = (id: string, name: string) => {
    const it = value().byId.get(id)
    if (it && it.name !== name)
      changeFiles([{ id, change: { name }, undo: { name: it.name }, run: () => backend.renameItem(id, name) }])
  }

  /** 戻ってきた項目を入れる。pins は消す前のピンの並びで、戻ってきたもののピンをその位置に戻す */
  const putBack = (back: Item[], pins: readonly string[] = []) => {
    const now = value().pins
    const want = new Set(back.map((it) => it.id))
    const order = [...pins.filter((id) => now.includes(id) || want.has(id)), ...now.filter((id) => !pins.includes(id))]
    setLib(withChanged(value(), back, [], value().folders, value().tagCovers, order))
    if (back.some((it) => pins.includes(it.id))) saveState()
  }

  const trash = backend.trash
  /** 削除済みから戻す。戻せなかったものがあれば知らせる */
  const restoreTrashed =
    trash &&
    (async (keys: string[], pins?: readonly string[]) => {
      try {
        putBack(await trash.restore(keys), pins)
      } catch (e) {
        notify(`復元に失敗しました：${messageOf(e)}`, 'error')
      }
    })
  /** 削除済みのものを OS のごみ箱へ移す。keys を省くとすべて移す */
  const purgeTrashed =
    trash &&
    (async (keys?: string[]) => {
      try {
        await trash.purge(keys)
      } catch (e) {
        notify(`完全な削除に失敗しました：${messageOf(e)}`, 'error')
      }
    })

  // 画面からすぐに消して削除済みへ移す。「元に戻す」は削除済みから戻す
  const del = backend.deleteItems
  const deleteItems =
    del &&
    ((ids: string[]) => {
      const its = ids.flatMap((id) => value().byId.get(id) ?? [])
      if (!its.length) return
      const pins = value().pins
      const pinned = its.some((it) => pins.includes(it.id))
      setLib(
        withChanged(
          value(),
          [],
          its.map((it) => it.id),
        ),
      )
      persist(async () => {
        const results = await del(its.map((it) => it.id)).catch((e: unknown) =>
          its.map((it) => ({ id: it.id, error: messageOf(e) })),
        )
        const keys: string[] = []
        const done: Item[] = []
        const failed: { it: Item; e: string }[] = []
        its.forEach((it, i) => {
          const r = results[i]
          if (r && 'key' in r) {
            keys.push(r.key)
            done.push(it)
          } else failed.push({ it, e: r?.error ?? '' })
        })
        const back = failed.map((f) => f.it)
        if (back.length) putBack(back, pins)
        if (pinned) saveState()
        if (its.length === 1 && failed[0]) notify(`削除に失敗しました：${messageOf(failed[0].e)}`, 'error')
        else if (failed.length) notify(`${namesOf(failed.map((f) => f.it))}の削除に失敗しました`, 'error')
        if (!done.length) return
        const one = done.length === 1 ? done[0] : undefined
        notify(one ? `「${one.name}」を削除しました` : `${done.length} 件を削除しました`, 'success', {
          icon: 'trash',
          ...(restoreTrashed && { action: { label: '元に戻す', run: () => void restoreTrashed(keys, pins) } }),
        })
      })
    })

  const allTags = () => [...value().tagGroups().keys()].toSorted((x, y) => x.localeCompare(y, 'ja'))

  const create = backend.createFolder
  const createFolder =
    create &&
    (async (name: string, place: ItemPlace) => {
      try {
        const f = await create(name, place)
        setLib(withFolder(value(), f))
        return f
      } catch (e) {
        fail(e)
        return undefined
      }
    })
  /** 「フォルダ / フォルダ / …」の並びのうち、まだないフォルダを作る。作れなければ undefined */
  const createPlace =
    create &&
    (async (path: string[]): Promise<ItemPlace | undefined> => {
      const { at, rest } = resolvePath(value(), path)
      try {
        let place = at ?? ROOT
        for (const name of rest) {
          const f = await create(name, place)
          setLib(withFolder(value(), f))
          place = { folder: f.id }
        }
        return place
      } catch (e) {
        fail(e)
        return undefined
      }
    })
  const addNote = async (name: string | undefined, place: ItemPlace) => {
    try {
      const it = await backend.createNote(newNoteName(value(), name), place)
      setLib(withItem(value(), it))
      return it
    } catch (e) {
      fail(e)
      return undefined
    }
  }
  /** ノートを作り、新しいタブで開く。o.newTab が Into ならそれで開く。open は開く所で、画面の中から作るときはその画面の page.open を渡す */
  const createNote = async (name?: string, o?: OpenIn, place: ItemPlace = ROOT, open = go) => {
    const it = await addNote(name, place)
    if (it) open({ s: 'note', id: it.id }, { newTab: o?.newTab || true })
  }

  const renameTag = (from: string, to: string, keepFrom = false) => {
    const re = retag(from, to)
    const affected = value().items.filter(
      (it) => it.tags.some((t) => re(t) !== t) || it.suggestion?.tags.some((c) => re(c.tag) !== c.tag),
    )
    setLib(withRenamedTag(value(), from, to, keepFrom))
    setSmartFolders(smartFolders().map((f) => ({ ...f, filter: withValues(f.filter, 'tag', re) })))
    const renamed = (v: View): View => (v.s === 'tag' ? { ...v, tag: re(v.tag) } : v)
    eachView(renamed)
    const settles = affected.map((it) =>
      hold({
        id: it.id,
        change: { tags: [...new Set(it.tags.map(re))] },
        rebase: (now) => ({
          tags: [...new Set(now.tags.map(re))],
          ...(now.suggestion && {
            suggestion: {
              ...now.suggestion,
              tags: now.suggestion.tags.map((c) => ({ ...c, tag: re(c.tag) })),
            },
          }),
        }),
      }),
    )
    persist(() =>
      backend.renameTag(from, to, keepFrom).finally(() => {
        for (const settle of settles) settle()
      }),
    )
    saveState()
  }
  // 件数が多いと 1 件ずつライブラリを作り直すのが重いので、画面はまとめて変え、ファイルは 1 件ずつ書く
  const removeTag = (tag: string) => {
    const gone = (t: string) => t === tag || t.startsWith(tag + '/')
    const its = value().items.filter((it) => hasTag(it, tag))
    if (!its.length) return
    setLib(
      withChanged(
        value(),
        its.map((it) => ({ ...it, tags: it.tags.filter((t) => !gone(t)) })),
        [],
      ),
    )
    for (const it of its) {
      const remove = it.tags.filter(gone)
      const settle = hold({
        id: it.id,
        change: { tags: it.tags.filter((t) => !gone(t)) },
        rebase: (now) => ({ tags: now.tags.filter((t) => !gone(t)) }),
      })
      persist(async () => {
        try {
          const r = await backend.saveItem(it.id, { tags: { remove } }).finally(settle)
          if (r.external) setLib(withChanged(value(), [r.item], []))
        } catch (e) {
          const now = value().byId.get(it.id)
          if (now) setLib(withChanged(value(), [{ ...now, tags: [...new Set([...now.tags, ...remove])] }], []))
          throw e
        }
      })
    }
  }
  const [merging, setMerging] = createSignal<{ from: string; to: string }>()
  // すでにあるタグの名前に変えるときは、統合するか別の名前にするかを聞く
  const requestRenameTag = (from: string, to: string) => {
    if (tagClash(value(), from, to).clash) {
      setMerging({ from, to })
    } else {
      setMerging(undefined)
      renameTag(from, to)
    }
  }
  const saveTagCover = (tag: string, cover: TagCoverPart[]) => {
    setLib(withTagCover(value(), tag, cover))
    persist(() => backend.saveTagCover(tag, cover))
  }
  const deleteTagCover = (tag: string) => {
    setLib(withTagCover(value(), tag))
    persist(() => backend.deleteTagCover(tag))
  }
  // 概要のあるタグが、どの項目にも付かなくなったら、概要を削除するか聞く
  const [goneTags, setGoneTags] = createSignal<string[]>([])
  const nextGoneTag = () => setGoneTags(goneTags().slice(1))
  createEffect(
    () => (lib().tagCovers.size ? { used: tagsUsed(lib()), covers: lib().tagCovers } : undefined),
    (now, before) => {
      if (!now || !before) return
      const gone = [...now.covers.keys()].filter((t) => !now.used.has(t) && before.used.has(t))
      if (gone.length) setGoneTags((g) => [...new Set([...g, ...gone])])
    },
  )
  const rename = backend.renameFolder
  const renameFolder =
    rename &&
    ((id: string, to: string) => {
      const f = value().folderBy.get(id)
      if (!f || f.name === to) return
      if (value().folders.some((x) => x.parent === f.parent && x.name === to)) {
        notify(`フォルダ「${to}」はすでに存在します`, 'error')
        return
      }
      persist(async () => {
        await rename(id, to)
        setLib(withRenamedFolder(value(), id, to))
      })
    })
  // 中の項目は外に出す
  const delFolder = backend.deleteFolder
  const deleteFolder =
    delFolder &&
    ((id: string) => {
      const f = value().folderBy.get(id)
      if (!f) return
      persist(async () => {
        await delFolder(id)
        setLib(withoutFolder(value(), id))
        const dest = value().placeName({ folder: f.parent })
        notify(`「${f.name}」を削除し、中の項目を${dest ? `「${dest}」` : 'ライブラリ直下'}に移動しました`, 'success')
      })
    })
  /** 拡張フォルダを作り、その ID を返す。一覧は後から届くので、届く前に開いても見つかるように先に足す */
  const createExt = backend.folders?.create
  const createExtensionFolder =
    createExt &&
    (async (type: string, name: string, place: ItemPlace) => {
      try {
        const f = await createExt(type, name, place)
        if (!value().folderBy.has(f.id)) {
          const now = new Date()
          setLib(
            withFolder(value(), {
              ...emptyFolder(f.id, f.name, place, now),
              type,
            }),
          )
        }
        return f.id
      } catch (e) {
        fail(e)
        return undefined
      }
    })
  /** 作ったフォルダの素材を詳細表示で開く。中の用意は、開いた種類のプラグインが行う */
  const createItemIn = backend.folders?.createItem
  const createFolderItem =
    createItemIn &&
    (async (type: string, name: string, place: ItemPlace) => {
      try {
        const id = await createItemIn(type, name, place)
        go({ s: 'asset', list: [id], index: 0 })
      } catch (e) {
        fail(e)
      }
    })
  const smartFolderNamed = (name: string, except?: string) =>
    smartFolders().some((f) => f.name === name && f.id !== except)
  const createSmartFolder = (filter: Condition, name = newSmartFolderName(smartFolders())) => {
    if (smartFolderNamed(name)) {
      notify(`スマートフォルダ「${name}」はすでに存在します`, 'error')
      return undefined
    }
    const f: SmartFolder = { id: newSmartFolderId(), name, filter: pruned(filter) }
    setSmartFolders([...smartFolders(), f])
    saveState()
    return f
  }
  /** 条件なしのスマートフォルダを作り、名前を入力できるようにして開く */
  const newSmartFolder = (filter: Condition) => {
    const f = createSmartFolder(filter)
    if (f) go({ s: 'smart', id: f.id, editing: true })
  }
  const renameSmartFolder = (id: string, to: string) => {
    const name = to.trim()
    if (!name || smartFolders().find((f) => f.id === id)?.name === name) return
    if (smartFolderNamed(name, id)) {
      notify(`スマートフォルダ「${name}」はすでに存在します`, 'error')
      return
    }
    setSmartFolders(smartFolders().map((f) => (f.id === id ? { ...f, name } : f)))
    saveState()
  }
  const saveSmartFolder = (id: string, filter: Condition) => {
    setSmartFolders(smartFolders().map((f) => (f.id === id ? { ...f, filter: pruned(filter) } : f)))
    saveState()
  }
  const deleteSmartFolder = (id: string) => {
    const f = smartFolders().find((x) => x.id === id)
    if (!f) return
    setSmartFolders(smartFolders().filter((x) => x.id !== id))
    saveState()
    notify(`スマートフォルダ「${f.name}」を削除しました`, 'success')
  }
  const [orphans, setOrphans] = createSignal(d.orphans ?? [])
  const [orphansHeld, setOrphansHeld] = createSignal(false)
  const settleOrphan = (meta: string, job?: () => Promise<void>) => {
    if (!job) return
    setOrphans(orphans().filter((o) => o.meta !== meta))
    persist(job)
  }

  /** ノートの本文を合わせて書き、結果を一覧に入れる。外部やプラグインの変更と重なったときは知らせる */
  const syncNote = async (id: string, base: string, body: string): Promise<Synced> => {
    const r = await backend.syncNote(id, base, body)
    const done = [r.item, r.copy].filter((it) => it !== undefined)
    if (done.length) setLib(withChanged(value(), done, []))
    const name = r.item?.name ?? ''
    if (r.copy)
      notify(`「${name}」が外部の変更と競合したため、外部の内容を「${r.copy.name}」として保存しました`, 'info')
    if (r.dropped)
      notify(`「${name}」が編集中の内容と競合したため、プラグイン「${r.dropped}」による変更を破棄しました`, 'info')
    return r
  }

  /** 本文を書き換えたノートから離れたことを、書き込みが終わってから知らせる */
  const left = backend.noteLeft
  const noteLeft = left && ((id: string) => void flush().then(() => left(id)))

  const togglePin = (id: string) => {
    setLib(withToggledPin(value(), id))
    saveState()
  }
  const pinItems = (ids: string[], on: boolean) => {
    const now = value()
    const pins = on ? [...new Set([...now.pins, ...ids])] : now.pins.filter((id) => !ids.includes(id))
    setLib(withChanged(now, [], [], now.folders, now.tagCovers, pins))
    saveState()
  }
  return {
    editItem,
    recentTags,
    tagItem,
    setAliases,
    moveItem,
    moveItems,
    approveTags,
    approveTagsMany,
    tagItems,
    renameItem,
    deleteItems,
    restoreTrashed,
    purgeTrashed,
    allTags,
    createFolder,
    createPlace,
    addNote,
    createNote,
    renameTag,
    removeTag,
    merging,
    setMerging,
    requestRenameTag,
    saveTagCover,
    deleteTagCover,
    goneTags,
    nextGoneTag,
    renameFolder,
    deleteFolder,
    createExtensionFolder,
    createFolderItem,
    createSmartFolder,
    newSmartFolder,
    renameSmartFolder,
    saveSmartFolder,
    deleteSmartFolder,
    orphans,
    setOrphans,
    orphansHeld,
    setOrphansHeld,
    settleOrphan,
    syncNote,
    noteLeft,
    togglePin,
    pinItems,
  }
}
