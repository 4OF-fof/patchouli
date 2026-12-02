import { type Accessor, createSignal, onCleanup } from 'solid-js'
import type { Backend, Dropped, Imported, JobStatus, Orphan } from '../backend'
import type { IconRef, ToastLevel } from '@patchouli/ui'
import type { NoteEditorApi } from '../editor/NoteEditor'
import { ownIcon } from '../plugins/icons'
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
import { extensionOf } from '../model/folder'
import type { SmartFolder } from '../model/smartFolder'
import type { TidyDecision } from './edits'
import type { Tab, View } from './view'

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
  /** 同じプラグインの同じ列で順番を待っている job の数 */
  waiting?: number
  onStop?: () => void
}

export interface BackgroundDeps {
  backend: Backend
  lib: Accessor<Library>
  setLib: (l: Library) => void
  setSmartFolders: (f: SmartFolder[]) => void
  setOrphans: (o: Orphan[]) => void
  setOrphansHeld: (held: boolean) => void
  currentTab: Accessor<Tab>
  view: () => View
  /** 重ねて表示（Peek）の段。閉じているあいだは undefined */
  peek: Accessor<View[] | undefined>
  editors: Map<number, NoteEditorApi>
  approveTags: (id: string, d: TidyDecision) => void
  forget: (ids: string[]) => void
  /** 消えたフォルダの画面をタブから外す。 */
  forgetFolders: (ids: string[]) => void
  notify: (message: string, level: ToastLevel) => void
}

/** 裏で届くもの（サムネイル・提案・外での変更・ドロップ・プラグインの作業）を受けてライブラリに反映する。 */
export function createBackground(d: BackgroundDeps) {
  const { backend, lib, setLib, setSmartFolders, setOrphans, setOrphansHeld } = d
  const { currentTab, view, peek, editors, approveTags, forget, forgetFolders, notify } = d
  // サムネイルは 1 枚ずつ届くので、少し溜めてからまとめて付ける
  let thumbs = new Map<string, Thumbnail>()
  let infos = new Map<string, ThumbInfo>()
  let flush = 0
  const stopThumbs = backend.onThumbnail((id, t) => {
    if ('info' in t) infos.set(id, t.info)
    else thumbs.set(id, t)
    flush ||= window.setTimeout(() => {
      setLib(withThumbs(lib(), thumbs, infos))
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
    const next = withSuggestions(lib(), s.items)
    setLib(next)
    // 選択済みの候補がないものは、分類の確認に残す
    if (s.apply)
      for (const it of next.pending()) {
        const tags = it.suggestion?.tags ?? []
        const chosen = tags.filter((t) => t.on).map((t) => t.tag)
        const place = it.suggestion?.places.find((x) => x.on)
        if (chosen.length || place)
          approveTags(it.id, {
            tags: chosen,
            rejected: tags.filter((t) => !t.on).map((t) => t.tag),
            place: place && placeOf(place),
          })
      }
  })
  onCleanup(() => stopSuggestions?.())

  const stopChanged =
    backend.onChanged?.((c) => {
      const s = c.state
      const before = lib().folders
      setLib(withChanged(lib(), c.items, c.removed, c.folders, c.tagCovers, s?.pins))
      if (c.folders) {
        const now = new Set(c.folders.map((f) => f.id))
        const gone = before.flatMap((f) => (now.has(f.id) ? [] : [f.id]))
        if (gone.length) forgetFolders(gone)
      }
      if (c.removed.length) forget(c.removed)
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
    const f = lib().folderBy.get(v.id)
    return f && (!extensionOf(f) || v.list) ? { folder: f.id } : ROOT
  }
  const [importing, setImporting] = createSignal(0)
  const importDropped = async (place = dropPlace()) => {
    if (!backend.importDropped) return []
    setImporting((n) => n + 1)
    try {
      const r = await backend.importDropped(place)
      if (r.failed.length) console.warn('取り込めなかったもの', r.failed)
      setLib(withAdded(lib(), r.items, r.folders))
      notify(importedNotice(r), r.failed.length ? 'error' : r.items.length ? 'success' : 'info')
      return r.items
    } catch (e) {
      notify(`取り込みに失敗しました：${e instanceof Error ? e.message : String(e)}`, 'error')
      return []
    } finally {
      setImporting((n) => n - 1)
    }
  }
  const importFiles = async (files: File[], place: ItemPlace) => {
    const take = backend.importData
    if (!take) return []
    setImporting((n) => n + 1)
    try {
      const done = await Promise.allSettled(files.map((f) => take(f, place)))
      const items = done.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
      const failed = done.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))
      if (failed.length) console.warn('取り込めなかったもの', failed)
      setLib(withAdded(lib(), items))
      if (failed.length) notify(`${failed.length} 件の取り込みに失敗しました`, 'error')
      return items
    } finally {
      setImporting((n) => n - 1)
    }
  }

  const intoNote = () => {
    const v = view()
    const editor = editors.get(currentTab().id)
    return v.s === 'note' && editor && !peek() ? { editor, place: placeOf(lib().byId.get(v.id) ?? ROOT) } : undefined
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
  const waves = progress()
  const hooking = progress()
  const inspecting = progress()
  const stopHookFailed =
    backend.onHookFailed?.((f) =>
      notify(`プラグイン「${f.plugin}」が「${f.item}」を処理できませんでした：${f.message}`, 'error'),
    ) ?? (() => {})
  onCleanup(stopHookFailed)
  const [jobs, setJobs] = createSignal<JobStatus[]>([])
  if (backend.jobs) {
    const j = backend.jobs
    void j.list().then(setJobs, (e: unknown) => console.warn('job を読めない', e))
    onCleanup(j.onChange(setJobs))
    onCleanup(j.onFailed((f) => notify(`プラグイン「${f.plugin}」の処理に失敗しました：${f.message}`, 'error')))
  }
  const stopJob = (id: number) =>
    void backend.jobs?.stop(id).catch((e: unknown) => console.warn('job を止められない', e))
  // job はプラグインの列ごとに 1 つずつ動くので、列ごとに 1 行にまとめ、待っている数を添える
  const jobActivities = (): Activity[] => {
    const byLane = new Map<string, JobStatus[]>()
    for (const x of jobs())
      if (x.state === 'waiting' || x.state === 'running') {
        const key = `${x.plugin}/${x.lane ?? ''}`
        byLane.set(key, [...(byLane.get(key) ?? []), x])
      }
    return [...byLane.entries()].map(([key, xs]) => {
      const run = xs.find((x) => x.state === 'running')
      const head = run ?? xs[0]
      return {
        key: `job-${key}`,
        icon: ownIcon(head.plugin),
        label: head.label,
        detail: run ? run.text || undefined : '待機中',
        rate: run?.value,
        waiting: xs.length - 1,
        onStop: () => stopJob(head.id),
      }
    })
  }
  const seenItems = backend.seenItems && watchSeen((ids) => backend.seenItems?.(ids))
  const openItem = backend.openedItems && watchOpened((ids) => backend.openedItems?.(ids))
  const [checking, setChecking] = createSignal(false)
  if (backend.pluginWork || backend.checking) {
    const poll = window.setInterval(() => {
      void backend.pluginWork?.().then((w) => {
        making.update(w.thumbnails)
        waves.update(w.waveforms)
        hooking.update(w.hooks)
        inspecting.update(w.inspections)
      })
      void backend.checking?.().then(setChecking)
    }, 1000)
    onCleanup(() => clearInterval(poll))
  }
  const working = (
    key: string,
    icon: IconRef,
    label: string,
    p: Progress,
    part: 'thumbnail' | 'waveform' | 'hook' | 'inspect',
  ) =>
    p.ids().size
      ? [{ key, icon, label, done: p.done(), total: p.total(), onStop: () => void backend.stopPluginWork?.(part) }]
      : []
  const activities = (): Activity[] => [
    ...(checking() ? [{ key: 'check', icon: 'sync' as const, label: 'ライブラリの整合性を確認中' }] : []),
    ...working('thumbs', 'image', 'サムネイルを作成中', making, 'thumbnail'),
    ...working('waves', 'audio', '音声を解析中', waves, 'waveform'),
    ...working('hooks', 'plugin', 'プラグインで処理中', hooking, 'hook'),
    ...working('inspect', 'plugin', 'プラグインで解析中', inspecting, 'inspect'),
    ...jobActivities(),
    ...(importing() ? [{ key: 'import', icon: 'import' as const, label: 'ファイルを取り込み中' }] : []),
  ]
  const flatSub = () => {
    const f = lib().placeName(dropPlace())
    return f ? `ドロップして「${f}」に追加します` : 'ドロップしてフォルダなしで取り込みます'
  }
  return {
    suggestions: () => suggestions,
    drag,
    importFiles,
    making,
    waves,
    seenItems,
    /** 開いている項目を足す。裏の処理でいちばん先にする */
    openItem,
    activities,
    flatSub,
    intoNote,
    /** タブごとに開いているノートのエディタ。ファイルのドロップと取り込みの入れ先 */
    editors,
  }
}
