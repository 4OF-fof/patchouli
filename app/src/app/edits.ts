import { type Accessor, type Setter, createEffect, createSignal, onSettled } from 'solid-js'
import type { Backend, ItemPatch, Orphan } from '../backend'
import type { Selection } from './selection'
import type { ToastInit, ToastLevel } from '@patchouli/ui'
import { onFlush } from '../model/persist'
import {
  type CoverPart,
  type Item,
  type Library,
  type Place as ItemPlace,
  ROOT,
  type Synced,
  type TagCoverPart,
  hasTag,
  newNoteName,
  newProjectName,
  placeOf,
  retag,
  samePlace,
  tagClash,
  tagsUsed,
  touchedLabel,
  withChanged,
  withItem,
  withGroup,
  withProject,
  withProjectCover,
  withRenamedProject,
  withRenamedTag,
  withTagCover,
  withToggledPin,
  withoutProject,
} from '../model/library'
import { resolvePath } from '../shell/places/places'
import { type Condition, pruned, withValues } from '../model/condition'
import { type SmartFolder, newSmartFolderId, newSmartFolderName } from '../model/smartFolder'
import type { Folder } from '../model/folder'
import { asNewTab, inNewTab } from '../shell/tabs/newTab'
import { messageOf, namesOf } from './notice'
import type { View } from './view'

/** まとめて移動するとき、結果を画面に反映する間隔（ms）。 */
const MOVE_SHOW_MS = 150

/** 分類の確認で 1 項目に下した判断。 */
export interface TidyDecision {
  tags: string[]
  /** 選ばなかった候補 */
  rejected: string[]
  /** 移動先。所属を変えないときはなし */
  place?: ItemPlace
}

export interface EditsDeps {
  backend: Backend
  lib: Accessor<Library>
  setLib: Setter<Library>
  folders: Accessor<Folder[]>
  setFolders: (f: Folder[]) => void
  smartFolders: Accessor<SmartFolder[]>
  setSmartFolders: (f: SmartFolder[]) => void
  saveState: () => void
  selection: Selection
  eachStack: (f: (s: View[]) => View[]) => void
  /** サイドバーのピンの画面を、名前の変更に合わせて書き換える。 */
  eachPin: (f: (v: View) => View) => void
  go: (v: View) => void
  forget: (ids: string[]) => void
  orphans?: Orphan[]
  persist: (job: () => Promise<void>) => void
  notify: (message: string, level: ToastLevel, more?: Pick<ToastInit, 'icon' | 'action' | 'onExpire'>) => void
  fail: (e: unknown) => void
  failLoad: (e: unknown) => void
}

/** 項目・タグ・プロジェクトを変える操作。先に画面を変え、書けなかったら元に戻す。 */
export function createEdits(d: EditsDeps) {
  const { backend, lib, setLib, folders, setFolders, smartFolders, setSmartFolders, saveState } = d
  const { selection, eachStack, eachPin, go, forget, persist, notify, fail, failLoad } = d
  // 文章が外で変わっていて書かなかったときは、読み直したものに替える。書けなかったときは元に戻す
  const editItem = (id: string, change: Partial<Item>, patch: ItemPatch) => {
    const it = lib().byId.get(id)
    if (!it) return
    const undo: Partial<Item> = Object.fromEntries(Object.entries(it).filter(([k]) => k in change))
    changeFile(id, change, undo, async () => {
      const r = await backend.saveItem(id, patch)
      if (!r.external) return undefined
      notify('外部で変更されたため再読み込みしました', 'info')
      return r.item
    })
  }
  const [recentTags, setRecentTags] = createSignal<string[]>([])
  onSettled(() => void backend.tagHistory?.().then(setRecentTags, failLoad))

  const tagItem = (id: string, tag: string, on: boolean) => {
    const tags = lib().byId.get(id)?.tags ?? []
    if (on) {
      const next = [tag, ...recentTags().filter((t) => t !== tag)].slice(0, 8)
      setRecentTags(next)
      persist(async () => backend.saveTagHistory?.(next))
    }
    editItem(
      id,
      { tags: on ? [...tags, tag] : tags.filter((t) => t !== tag) },
      { tags: on ? { add: [tag] } : { remove: [tag] } },
    )
  }
  const setAliases = (id: string, aliases: string[]) => {
    const old = lib().byId.get(id)?.aliases ?? []
    editItem(
      id,
      { aliases },
      { aliases: { add: aliases.filter((a) => !old.includes(a)), remove: old.filter((a) => !aliases.includes(a)) } },
    )
  }
  // 先に画面を変えておき、ファイルを変えられなかったら元に戻す
  const changeFile = (id: string, change: Partial<Item>, undo: Partial<Item>, run: () => Promise<Item | undefined>) => {
    // 同じ操作の中で先に変えたものを消さないよう、まだ反映されていない変更に重ねる
    const put = (c: Partial<Item>) =>
      setLib((l) => {
        const now = l.byId.get(id)
        return now ? withChanged(l, [{ ...now, ...c }], []) : l
      })
    put(change)
    persist(async () => {
      try {
        const done = await run()
        if (done) setLib(withChanged(lib(), [done], []))
      } catch (e) {
        put(undo)
        throw e
      }
    })
  }
  const moveItem = (id: string, to: ItemPlace) => {
    const it = lib().byId.get(id)
    if (it && !samePlace(it, to)) changeFile(id, { ...to }, placeOf(it), () => backend.moveItem(id, to))
  }
  // 1 件ずつ動かし、動かせなかったものは元に戻して名前を知らせる。
  // 1 件ごとにライブラリを作り直すと件数が多いときに重いので、結果は一定の間隔でまとめて反映する
  const moveItems = (ids: string[], to: ItemPlace) => {
    const its = ids.flatMap((id) => lib().byId.get(id) ?? []).filter((it) => !samePlace(it, to))
    if (its.length <= 1) {
      if (its[0]) moveItem(its[0].id, to)
      return
    }
    setLib(
      withChanged(
        lib(),
        its.map((it) => ({ ...it, ...to })),
        [],
      ),
    )
    selection.clear()
    persist(async () => {
      const failed: Item[] = []
      let changed: Item[] = []
      let shown = performance.now()
      const show = () => {
        if (changed.length) setLib(withChanged(lib(), changed, []))
        changed = []
        shown = performance.now()
      }
      for (const it of its) {
        try {
          const done = await backend.moveItem(it.id, to)
          if (done) changed.push(done)
        } catch {
          const now = lib().byId.get(it.id)
          if (now) changed.push({ ...now, ...placeOf(it) })
          failed.push(it)
        }
        if (performance.now() - shown >= MOVE_SHOW_MS) show()
      }
      show()
      const place = `「${lib().placeName(to) ?? '所属なし'}」へ`
      const moved = its.length - failed.length
      if (failed.length)
        notify(
          `${moved ? `${moved} 件を${place}移動しました。` : ''}${namesOf(failed)}は、同じ名前のファイルが存在するため移動できませんでした`,
          'error',
        )
      else notify(`${moved} 件を${place}移動しました`, 'success')
    })
  }
  const approveTags = (id: string, decision: TidyDecision) => {
    const it = lib().byId.get(id)
    if (!it) return
    const add = decision.tags.filter((t) => !it.tags.includes(t))
    if (add.length) editItem(id, { tags: [...it.tags, ...add] }, { tags: { add } })
    if (decision.place) moveItem(id, decision.place)
    const decisions = backend.tagDecisions
    if (decisions) persist(() => decisions.record(id, decision.tags, decision.rejected))
  }
  const undoTags = (before: Item) => {
    const it = lib().byId.get(before.id)
    if (!it) return
    const remove = it.tags.filter((t) => !before.tags.includes(t))
    if (remove.length) editItem(it.id, { tags: before.tags }, { tags: { remove } })
    moveItem(it.id, placeOf(before))
    const decisions = backend.tagDecisions
    if (decisions) persist(() => decisions.undo(it.id))
  }
  const tagItems = (ids: string[], tag: string, on: boolean) => {
    for (const id of ids) if (lib().byId.get(id)?.tags.includes(tag) !== on) tagItem(id, tag, on)
  }
  const renameItem = (id: string, name: string) => {
    const it = lib().byId.get(id)
    if (it && it.name !== name) changeFile(id, { name }, { name: it.name }, () => backend.renameItem(id, name))
  }

  // 画面からはすぐに消し、ごみ箱へは「元に戻す」の通知が消えてから移す。窓を閉じるときは待たずに移す
  const deleteItems = (ids: string[]) => {
    const del = backend.deleteItem
    const its = ids.flatMap((id) => lib().byId.get(id) ?? [])
    if (!del || !its.length) return
    const pins = lib().pins
    const pinned = its.some((it) => pins.includes(it.id))
    const restore = (back: Item[]) => {
      const now = lib().pins
      const want = new Set(back.map((it) => it.id))
      const order = [
        ...pins.filter((id) => now.includes(id) || want.has(id)),
        ...now.filter((id) => !pins.includes(id)),
      ]
      setLib(withChanged(lib(), back, [], lib().projects, lib().tagCovers, order))
      if (back.some((it) => pins.includes(it.id))) saveState()
    }
    setLib(
      withChanged(
        lib(),
        [],
        its.map((it) => it.id),
      ),
    )
    forget(its.map((it) => it.id))

    let settled = false
    const commit = () => {
      if (settled) return
      settled = true
      off()
      persist(async () => {
        const failed: { it: Item; e: unknown }[] = []
        for (const it of its)
          await del(it.id).catch((e: unknown) => {
            failed.push({ it, e })
          })
        if (failed.length) restore(failed.map((f) => f.it))
        if (pinned) saveState()
        if (its.length === 1 && failed[0]) notify(`削除に失敗しました：${messageOf(failed[0].e)}`, 'error')
        else if (failed.length) notify(`${namesOf(failed.map((f) => f.it))}の削除に失敗しました`, 'error')
      })
    }
    const undo = () => {
      if (settled) return
      settled = true
      off()
      restore(its)
    }
    const off = onFlush(commit)
    const one = its.length === 1 ? its[0] : undefined
    notify(one ? `「${one.name}」をごみ箱に移動しました` : `${its.length} 件をごみ箱に移動しました`, 'success', {
      icon: 'trash',
      action: { label: '元に戻す', run: undo },
      onExpire: commit,
    })
  }

  const allTags = () => [...lib().tagGroups().keys()].toSorted((x, y) => x.localeCompare(y, 'ja'))

  const createProject = async () => {
    const name = newProjectName(lib())
    try {
      const p = await backend.createProject(name)
      setLib(withProject(lib(), p))
      go({ s: 'project', id: p.id, editing: true })
    } catch (e) {
      fail(e)
    }
  }
  const createGroup = async (place: ItemPlace) => {
    const create = backend.createGroup
    if (!create) return undefined
    try {
      const g = await create('新しいグループ', place)
      setLib(withGroup(lib(), g))
      return g
    } catch (e) {
      fail(e)
      return undefined
    }
  }
  /** 「プロジェクト / グループ / …」の並びのうち、まだない所属を作る。作れなければ undefined */
  const createPlace = async (path: string[]): Promise<ItemPlace | undefined> => {
    const { at, rest } = resolvePath(lib(), path)
    try {
      let place = at
      let names = rest
      if (!place) {
        const [name = '', ...more] = rest
        const p = await backend.createProject(name)
        setLib(withProject(lib(), p))
        place = { project: p.id, group: null }
        names = more
      }
      for (const name of names) {
        if (!backend.createGroup) throw new Error('グループを作成できません')
        const g = await backend.createGroup(name, place)
        setLib(withGroup(lib(), g))
        place = { project: g.project, group: g.id }
      }
      return place
    } catch (e) {
      fail(e)
      return undefined
    }
  }
  const addNote = async (name: string | undefined, place: ItemPlace) => {
    try {
      const it = await backend.createNote(newNoteName(lib(), name), place)
      setLib(withItem(lib(), it))
      return it
    } catch (e) {
      fail(e)
      return undefined
    }
  }
  const createNote = async (name?: string) => {
    // 作り終えるのを待つあいだに新しいタブで開く印が外れるので、取っておいて開くときに立て直す
    const into = inNewTab()
    const it = await addNote(name, ROOT)
    if (!it) return
    const open = () => go({ s: 'note', id: it.id })
    if (into) asNewTab(open, into)
    else open()
  }

  const renameTag = (from: string, to: string, keepFrom = false) => {
    const re = retag(from, to)
    setLib(withRenamedTag(lib(), from, to, keepFrom))
    setSmartFolders(smartFolders().map((f) => ({ ...f, filter: withValues(f.filter, 'tag', re) })))
    const renamed = (v: View): View => (v.s === 'tag' ? { ...v, tag: re(v.tag) } : v)
    eachStack((s) => s.map(renamed))
    eachPin(renamed)
    persist(() => backend.renameTag(from, to, keepFrom))
    saveState()
  }
  // 件数が多いと 1 件ずつライブラリを作り直すのが重いので、画面はまとめて変え、ファイルは 1 件ずつ書く
  const removeTag = (tag: string) => {
    const gone = (t: string) => t === tag || t.startsWith(tag + '/')
    const its = lib().items.filter((it) => hasTag(it, tag))
    if (!its.length) return
    setLib(
      withChanged(
        lib(),
        its.map((it) => ({ ...it, tags: it.tags.filter((t) => !gone(t)) })),
        [],
      ),
    )
    for (const it of its) {
      const remove = it.tags.filter(gone)
      persist(async () => {
        try {
          const r = await backend.saveItem(it.id, { tags: { remove } })
          if (r.external) setLib(withChanged(lib(), [r.item], []))
        } catch (e) {
          const now = lib().byId.get(it.id)
          if (now) setLib(withChanged(lib(), [{ ...now, tags: [...new Set([...now.tags, ...remove])] }], []))
          throw e
        }
      })
    }
  }
  const [merging, setMerging] = createSignal<{ from: string; to: string }>()
  // すでにあるタグの名前に変えるときは、統合するか別の名前にするかを聞く
  const requestRenameTag = (from: string, to: string) => {
    if (tagClash(lib(), from, to).clash) {
      setMerging({ from, to })
    } else {
      setMerging(undefined)
      renameTag(from, to)
    }
  }
  const saveTagCover = (tag: string, cover: TagCoverPart[]) => {
    setLib(withTagCover(lib(), tag, cover))
    persist(() => backend.saveTagCover(tag, cover))
  }
  const deleteTagCover = (tag: string) => {
    setLib(withTagCover(lib(), tag))
    persist(() => backend.deleteTagCover(tag))
  }
  // 概要のあるタグが、どの項目にも付かなくなったら、概要を削除するか聞く
  const [goneTags, setGoneTags] = createSignal<string[]>([])
  const nextGoneTag = () => setGoneTags(goneTags().slice(1))
  let tagsBefore = lib()
  createEffect(
    () => lib(),
    (now) => {
      const before = tagsBefore
      tagsBefore = now
      const had = tagsUsed(before)
      const has = tagsUsed(now)
      const gone = [...now.tagCovers.keys()].filter((t) => !has.has(t) && had.has(t))
      if (gone.length) setGoneTags((g) => [...new Set([...g, ...gone])])
    },
  )
  const saveProjectCover = (id: string, cover: CoverPart[]) => {
    setLib(withProjectCover(lib(), id, cover))
    persist(() => backend.saveProject(id, cover))
  }
  const renameProject = (id: string, to: string) => {
    const rename = backend.renameProject
    if (!rename) return
    if (lib().projects.some((p) => p.name === to)) {
      notify(`プロジェクト「${to}」はすでに存在します`, 'error')
      return
    }
    persist(async () => {
      await rename(id, to)
      setLib(withRenamedProject(lib(), id, to))
    })
  }
  const deleteProject = (id: string) => {
    const del = backend.deleteProject
    if (!del) return
    const name = lib().projectBy.get(id)?.name ?? ''
    persist(async () => {
      await del(id)
      setLib(withoutProject(lib(), id))
      eachStack((s) => {
        const rest = s.filter((v) => !(v.s === 'project' && v.id === id))
        return rest.length ? rest : [{ s: 'all' }]
      })
      saveState()
      notify(`プロジェクト「${name}」を削除し、中の項目を所属なしに移動しました`, 'success')
    })
  }
  /** 作った拡張フォルダの画面を開く。一覧は後から届くので、届く前に開いても見つかるように先に足す */
  const createFolder = async (type: string, name: string) => {
    const create = backend.folders?.create
    if (!create) return
    try {
      const f = await create(type, name)
      if (!folders().some((x) => x.id === f.id)) {
        const now = new Date()
        const made = {
          id: f.id,
          name: f.name,
          type,
          cover: {},
          mtime: now.getTime(),
          touched: touchedLabel(now, now),
          assets: f.assets,
        }
        setFolders([made, ...folders()])
      }
      go({ s: 'folder', id: f.id })
    } catch (e) {
      fail(e)
    }
  }
  const renameFolder = (id: string, to: string) => {
    const rename = backend.folders?.rename
    if (!rename) return
    persist(async () => {
      await rename(id, to)
      setFolders(folders().map((f) => (f.id === id ? { ...f, name: to } : f)))
    })
  }
  const deleteFolder = (id: string) => {
    const del = backend.folders?.delete
    const f = folders().find((x) => x.id === id)
    if (!del || !f) return
    persist(async () => {
      await del(id)
      setFolders(folders().filter((x) => x.id !== id))
      eachStack((s) => {
        const rest = s.filter((v) => !(v.s === 'folder' && v.id === id))
        return rest.length ? rest : [{ s: 'all' }]
      })
      notify(`「${f.name}」をごみ箱に移動しました`, 'success')
    })
  }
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
    eachStack((s) => {
      const rest = s.filter((v) => !(v.s === 'smart' && v.id === id))
      return rest.length ? rest : [{ s: 'clist' }]
    })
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

  /** ノートの本文を合わせた結果を一覧に入れ、外部やプラグインの変更と重なったときは知らせる */
  const noteSynced = (r: Synced) => {
    const done = [r.item, r.copy].filter((it) => it !== undefined)
    if (done.length) setLib(withChanged(lib(), done, []))
    const name = r.item?.name ?? ''
    if (r.copy)
      notify(`「${name}」の本文が外部での変更と重なったため、外部の内容を「${r.copy.name}」として保存しました`, 'info')
    if (r.dropped)
      notify(
        `「${name}」の本文が編集中の内容と重なったため、プラグイン「${r.dropped}」による変更を破棄しました`,
        'info',
      )
  }

  const togglePin = (id: string) => {
    setLib(withToggledPin(lib(), id))
    saveState()
  }
  const pinItems = (ids: string[], on: boolean) => {
    let next = lib()
    for (const id of ids) if (next.pins.includes(id) !== on) next = withToggledPin(next, id)
    setLib(next)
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
    undoTags,
    tagItems,
    renameItem,
    deleteItems,
    allTags,
    createProject,
    createGroup,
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
    saveProjectCover,
    renameProject,
    deleteProject,
    createFolder,
    renameFolder,
    deleteFolder,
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
    noteSynced,
    togglePin,
    pinItems,
  }
}
