import { onCleanup } from 'solid-js'
import { messageOf } from '../../app/notice'
import { useBackend, useNotify, useItemActions } from '../../app/services'
import { type EntryItem, isNoteEntry } from '../../model/archive'
import type { ItemView } from '../../model/format'
import type { ViewHost } from '../asset/Stage'

/** アーカイブの中のファイルを、開いたものから取り出して素材と同じように表示する。 */
export function createEntrySource(items: EntryItem[]) {
  const backend = useBackend()
  const itemActions = useItemActions()
  const { notify } = useNotify()
  const actions = backend.archive
  const byId = new Map(items.map((it) => [it.id, it]))
  let running: { id: string; stop: AbortController; done: Promise<void> } | undefined
  onCleanup(() => running?.stop.abort())

  const extract = (id: string): Promise<void> => {
    const it = byId.get(id)
    if (!it || !actions) return Promise.resolve()
    if (running?.id === id) return running.done
    // 送っている途中のファイルは、取り出しを待たずに次へ移る
    running?.stop.abort()
    const stop = new AbortController()
    const done = actions.extract(it.archive, it.path, stop.signal).then(
      (r) => {
        it.src = r.url
      },
      (e: unknown) => {
        if (running?.id === id) running = undefined
        if (!stop.signal.aborted) notify(`ファイルの展開に失敗しました：${messageOf(e)}`, 'error')
        throw e
      },
    )
    running = { id, stop, done }
    return done
  }
  const after =
    <T>(run: (id: string) => Promise<T>) =>
    async (id: string) => {
      await extract(id)
      return run(id)
    }

  const h = itemActions.viewHost
  const host: ViewHost | undefined = h
    ? {
        ...h,
        view: after(async (id): Promise<ItemView | null> => {
          const it = byId.get(id)
          if (!it || !isNoteEntry(it) || !actions) return h.view(id)
          return { kind: 'note', text: await actions.text(it.archive, it.path) }
        }),
        details: h.details && after(h.details),
        waveform: async (id: string) => {
          const it = byId.get(id)
          return (it && actions?.waveform(it.archive, it.path)) ?? null
        },
      }
    : undefined

  /** 実行ファイルは既定のアプリで開かない */
  const openDefault = (id: string) => {
    const it = byId.get(id)
    const open = backend.openItemDefault
    return it && !it.executable && open ? () => extract(id).then(() => open(id)) : undefined
  }
  return { host, openDefault }
}
