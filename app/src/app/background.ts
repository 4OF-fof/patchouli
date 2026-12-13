import { type Accessor, createSignal, onCleanup } from 'solid-js'
import type { Backend, Dropped, Imported, Orphan } from '../backend'
import type { IconRef, ToastLevel } from '@patchouli/ui'
import type { NoteEditorApi } from '../editor/NoteEditor'
import { watchOpened, watchSeen } from './seen'
import {
  type Library,
  type Place as ItemPlace,
  ROOT,
  type Suggestion,
  type ThumbInfo,
  type Thumbnail,
  placeOf,
  withAdded,
  withChanged,
  withSuggestions,
  withThumbs,
} from '../model/library'
import type { SmartFolder } from '../model/smartFolder'
import type { TidyDecision } from './edits'
import type { View } from './view'

const importedNotice = (r: Imported) => {
  const n = r.items.length
  const parts = [n ? `${n} 件を取り込みました` : '取り込めるファイルがありませんでした']
  if (r.folders.length) parts.push(`フォルダ ${r.folders.length} 件`)
  if (r.skipped) parts.push(`${r.skipped} 件はライブラリ内のファイルなどのためスキップしました`)
  if (r.failed.length) parts.push(`${r.failed.length} 件の取り込みに失敗しました`)
  return parts.join('、')
}

// 作り始めてから頼まれた素材を覚えておき、途中で増えたら total も増やす
function progress() {
  const [ids, setIds] = createSignal<ReadonlySet<string>>(new Set())
  const [seen, setSeen] = createSignal(0)
  let all = new Set<string>()
  const update = (now: string[]) => {
    if (!now.length) all = new Set()
    for (const id of now) all.add(id)
    if (now.length !== ids().size || now.some((id) => !ids().has(id))) setIds(new Set(now))
    setSeen(all.size)
  }
  return { ids, done: () => seen() - ids().size, total: seen, update }
}
type Progress = ReturnType<typeof progress>

/** 裏で進めている処理。帯に進み具合を出す。 */
export interface Activity {
  key: string
  icon: IconRef
  label: string
  /** 名前の下に出す、いま何をしているか */
  detail?: string
  done?: number
  total?: number
  /** 進み具合（0〜1）。件数で数えられないもの */
  rate?: number
  onStop?: () => void
}

export interface BackgroundDeps {
  backend: Backend
  /** ライブラリの値。作り直したものを setLib に渡す */
  value: Accessor<Library>
  setLib: (l: Library) => void
  setSmartFolders: (f: SmartFolder[]) => void
  setOrphans: (o: Orphan[]) => void
  setOrphansHeld: (held: boolean) => void
  /** 操作している画面。ファイルのドロップの取り込み先を決める */
  view: () => View
  approveTagsMany: (list: { id: string; decision: TidyDecision }[]) => void
  notify: (message: string, level: ToastLevel) => void
}

/** 裏で届くもの（サムネイル・提案・外での変更・ドロップ・プラグインの作業）を受けてライブラリに反映する。 */
export function createBackground(d: BackgroundDeps) {
  const { backend, value, setLib, setSmartFolders, setOrphans, setOrphansHeld } = d
  const { view, approveTagsMany, notify } = d
  // サムネイルは 1 枚ずつ届くので、少し溜めてからまとめて付ける
  let thumbs = new Map<string, Thumbnail>()
  let infos = new Map<string, ThumbInfo>()
  let flush = 0
  const stopThumbs = backend.onThumbnail((id, t) => {
    if ('info' in t) infos.set(id, t.info)
    else thumbs.set(id, t)
    flush ||= window.setTimeout(() => {
      setLib(withThumbs(value(), thumbs, infos))
      thumbs = new Map()
      infos = new Map()
      flush = 0
    }, 150)
  })
  onCleanup(() => {
    stopThumbs()
    clearTimeout(flush)
  })

  let suggestions: Record<string, Suggestion> | undefined
  const stopSuggestions = backend.tagDecisions?.onSuggestions((s) => {
    suggestions = s.items
    const next = withSuggestions(value(), s.items)
    setLib(next)
    // 選択済みの候補がないものは、分類の確認に残す
    if (s.apply) {
      const batch: { id: string; decision: TidyDecision }[] = []
      for (const it of next.pending()) {
        const tags = it.suggestion?.tags ?? []
        const chosen = tags.filter((t) => t.on).map((t) => t.tag)
        const place = it.suggestion?.places.find((x) => x.on)
        if (chosen.length || place)
          batch.push({
            id: it.id,
            decision: {
              tags: chosen,
              rejected: tags.filter((t) => !t.on).map((t) => t.tag),
              place: place && placeOf(place),
            },
          })
      }
      if (batch.length) approveTagsMany(batch)
    }
  })
  onCleanup(() => stopSuggestions?.())

  const stopChanged =
    backend.onChanged?.((c) => {
      const s = c.state
      setLib(withChanged(value(), c.items, c.removed, c.folders, c.tagCovers, s?.pins))
      if (s?.smartFolders) setSmartFolders(s.smartFolders)
      if (c.orphans) {
        setOrphans(c.orphans)
        setOrphansHeld(false)
      }
      if (c.problems.length) {
        console.warn('読めなかったもの', c.problems)
        notify(`${c.problems.length} 件を読み込めませんでした`, 'error')
      }
    }) ?? (() => {})
  onCleanup(stopChanged)

  const [drag, setDrag] = createSignal<Dropped>()
  const dropPlace = (): ItemPlace => {
    const v = view()
    if (v.s !== 'folder') return ROOT
    const f = value().folderBy.get(v.id)
    return f ? { folder: f.id } : ROOT
  }
  const [importing, setImporting] = createSignal(0)
  const importDropped = async (place = dropPlace()) => {
    if (!backend.importDropped) return []
    setImporting((n) => n + 1)
    try {
      const r = await backend.importDropped(place)
      if (r.failed.length) console.warn('取り込めなかったもの', r.failed)
      setLib(withAdded(value(), r.items, r.folders))
      notify(importedNotice(r), r.failed.length ? 'error' : r.items.length ? 'success' : 'info')
      return r.items
    } catch (e) {
      notify(`取り込みに失敗しました：${e instanceof Error ? e.message : String(e)}`, 'error')
      return []
    } finally {
      setImporting((n) => n - 1)
    }
  }
  const take = backend.importData
  const importFiles =
    take &&
    (async (files: File[], place: ItemPlace) => {
      setImporting((n) => n + 1)
      try {
        const done = await Promise.allSettled(files.map((f) => take(f, place)))
        const items = done.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
        const failed = done.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))
        if (failed.length) console.warn('取り込めなかったもの', failed)
        setLib(withAdded(value(), items))
        if (failed.length) notify(`${failed.length} 件の取り込みに失敗しました`, 'error')
        return items
      } finally {
        setImporting((n) => n - 1)
      }
    })

  const [noteEditor, setNoteEditor] = createSignal<NoteEditorApi>()
  const intoNote = () => {
    const v = view()
    const editor = noteEditor()
    return v.s === 'note' && editor ? { editor, place: placeOf(value().byId.get(v.id) ?? ROOT) } : undefined
  }
  const stopDrag =
    backend.onFileDrag?.((e) => {
      const into = intoNote()
      if (e.type === 'enter') setDrag(e.dropped)
      else if (e.type === 'over') into?.editor.dropAt(e)
      else if (e.type === 'drop') {
        setDrag(undefined)
        into?.editor.dropAt(undefined)
        if (!e.dropped.files) return
        const at = { x: e.x, y: e.y }
        if (into) void importDropped(into.place).then((items) => into.editor.insertItems(items, at))
        else void importDropped()
      } else if (e.type === 'leave') {
        setDrag(undefined)
        into?.editor.dropAt(undefined)
      }
    }) ?? (() => {})
  onCleanup(stopDrag)
  const making = progress()
  const remaking = progress()
  const waves = progress()
  const inspecting = progress()
  const seenItems = backend.seenItems && watchSeen((ids) => backend.seenItems?.(ids))
  const openItem = backend.openedItems && watchOpened((ids) => backend.openedItems?.(ids))
  const [checking, setChecking] = createSignal(false)
  const stopWork =
    backend.watchWork?.((w) => {
      making.update(w.thumbnails)
      remaking.update(w.quietThumbnails)
      waves.update(w.waveforms)
      inspecting.update(w.inspections)
      setChecking(w.checking)
    }) ?? (() => {})
  onCleanup(stopWork)
  const working = (
    key: string,
    icon: IconRef,
    label: string,
    p: Progress,
    part: 'thumbnail' | 'waveform' | 'inspect',
  ) =>
    p.ids().size
      ? [{ key, icon, label, done: p.done(), total: p.total(), onStop: () => void backend.stopPluginWork?.(part) }]
      : []
  const activities = (): Activity[] => [
    ...(checking() ? [{ key: 'check', icon: 'sync' as const, label: 'ライブラリの整合性を確認中' }] : []),
    ...working('thumbs', 'image', 'サムネイルを作成中', making, 'thumbnail'),
    ...working('waves', 'audio', '音声を解析中', waves, 'waveform'),
    ...working('inspect', 'plugin', 'プラグインで解析中', inspecting, 'inspect'),
    ...(importing() ? [{ key: 'import', icon: 'import' as const, label: 'ファイルを取り込み中' }] : []),
  ]
  const flatSub = () => {
    const f = value().placeName(dropPlace())
    return f ? `ドロップして「${f}」に追加します` : 'ドロップしてライブラリに追加します'
  }
  return {
    suggestions: () => suggestions,
    drag,
    importFiles,
    /** サムネイルか波形を作成中か */
    isMaking: (id: string) => making.ids().has(id) || remaking.ids().has(id) || waves.ids().has(id),
    seenItems,
    /** 開いている項目を足す。裏の処理でいちばん先にする */
    openItem,
    activities,
    flatSub,
    intoNote,
    /** ファイルのドロップを editor に入れる。操作しているノートの画面が置き、返す関数で外す */
    dropTo: (editor: NoteEditorApi) => {
      setNoteEditor(editor)
      return () => setNoteEditor((now) => (now === editor ? undefined : now))
    },
  }
}
