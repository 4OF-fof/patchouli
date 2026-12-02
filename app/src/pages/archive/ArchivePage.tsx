import { For, Loading, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js'
import { useBackend, useLibrary, useNotify } from '../../app/services'
import { messageOf } from '../../app/notice'
import { ThumbMakingProvider } from '../../media/Thumb/Thumb'
import type { ArchiveThumb } from '../../backend/types'
import {
  type ArchiveFolder,
  type EntryItem,
  archiveTree,
  entryId,
  filesUnder,
  sameThumb,
  withThumb,
} from '../../model/archive'
import { type Item, thumbOf } from '../../model/library'
import { bytes } from '../../model/units'
import { PageBar } from '@patchouli/frame'
import { usePage } from '../../shell/page'
import type { OpenIn } from '../../shell/tabs/newTab'
import { EmptyState, IconButton } from '@patchouli/ui'
import { FolderSection, ItemSort, PinnedGrids, ViewTools, createCollection } from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import type { ArchiveView } from '.'
import styles from '../collection/Collection.module.css'

const FACES = 3

/** アーカイブの中。フォルダと中のアーカイブをカードで並べ、ファイルを一覧と同じグリッドで並べる。 */
export function ArchivePage(props: { view: ArchiveView }) {
  const page = usePage()
  const backend = useBackend()
  const { lib } = useLibrary()
  const notice = useNotify()
  const actions = () => backend.archive
  const leaving = new AbortController()
  onCleanup(() => leaving.abort())
  const entries = createMemo(async () => {
    try {
      return { list: (await actions()?.entries(props.view.id, leaving.signal)) ?? [] }
    } catch (error) {
      return { error }
    }
  })
  // lib は項目が変わるたびに作り直される。形式はそのたびに読み直さない
  const formats = () => untrack(() => lib().formats)
  const tree = createMemo(() => {
    const list = entries().list
    return list && archiveTree(props.view.id, list, formats())
  })
  const here = () => tree()?.folders.get(props.view.path)
  const [flat, setFlat] = createSignal(false)
  const c = createCollection({ kind: 'archive', items: () => [], facets: [], sort: 'name' })

  // サムネイルが届いた項目だけを作り直し、ほかのカードは描き直さない
  const thumbed = new Map<string, EntryItem>()
  /** サムネイルの結果（生成できなかったことも含む）が届いた項目 */
  const answered = new Set<string>()
  const [version, setVersion] = createSignal(0)
  const latest = (it: EntryItem) => thumbed.get(it.id) ?? it
  const waiting: ArchiveThumb[] = []
  let timer = 0
  const flush = () => {
    timer = 0
    for (const t of waiting.splice(0)) {
      const id = entryId(props.view.id, t.path)
      const it = thumbed.get(id) ?? tree()?.files.get(id)
      if (it && !sameThumb(it, t)) thumbed.set(id, withThumb(it, t))
      answered.add(id)
    }
    setVersion((v) => v + 1)
  }
  onCleanup(() => clearTimeout(timer))
  const onThumb = (t: ArchiveThumb) => {
    waiting.push(t)
    timer ||= window.setTimeout(flush, 100)
  }

  // 表紙は目次だけで決まるので、サムネイルが届くたびに全ファイルをたどらない
  const faces = new WeakMap<ArchiveFolder, EntryItem[]>()
  const facesOf = (f: ArchiveFolder) => {
    const known = faces.get(f)
    if (known) return known
    const all = filesUnder(f)
    const thumbs = all.filter((it) => formats().get(it.ext)?.thumbnail)
    const picked = (thumbs.length ? thumbs : all).slice(0, FACES)
    faces.set(f, picked)
    return picked
  }
  const wanted = createMemo(() => {
    const d = here()
    if (!d) return []
    return flat() ? filesUnder(d) : [...d.files, ...d.folders.flatMap(facesOf)]
  })
  const [thumbing, setThumbing] = createSignal(false)
  createEffect(
    () => ({ paths: wanted().map((it) => it.path), a: actions(), id: props.view.id }),
    ({ paths, a, id }) => {
      if (!paths.length || !a) return undefined
      const stop = new AbortController()
      setThumbing(true)
      a.thumbs(id, paths, onThumb, stop.signal)
        .catch((e: unknown) => {
          if (!stop.signal.aborted) console.warn(`サムネイルを生成できない: ${props.view.name}`, e)
        })
        .finally(() => {
          if (!stop.signal.aborted) setThumbing(false)
        })
      return () => stop.abort()
    },
  )
  const making = (id: string) => {
    version()
    if (!thumbing() || answered.has(id)) return false
    const it = tree()?.files.get(id)
    const f = it && !it.encrypted ? formats().get(it.ext) : undefined
    return !!f && f.thumbnail && !f.link
  }

  const isArchive = (it: EntryItem) => !!formats().get(it.ext)?.archive
  const files = createMemo(() => {
    version()
    const d = here()
    return d ? (flat() ? filesUnder(d) : d.files).map(latest) : []
  })
  // 中のアーカイブはフォルダと同じカードにする。サブフォルダの項目も出すときはファイルとして並べる
  const items = createMemo(() => c.arrange(flat() ? files() : files().filter((it) => !isArchive(it))))
  const nested = () => (flat() ? [] : files().filter(isArchive))
  const folders = () => (flat() ? [] : (here()?.folders ?? []))
  const folderFaces = (f: ArchiveFolder) => {
    version()
    return facesOf(f).map((it) => ({ ...thumbOf(latest(it), 'S'), id: undefined }))
  }

  const [opening, setOpening] = createSignal(false)
  const openNested = async (it: EntryItem, o?: OpenIn) => {
    const a = actions()
    if (!a || opening()) return
    setOpening(true)
    try {
      const r = await a.extract(props.view.id, it.path, leaving.signal)
      page.open({ s: 'archive', id: r.id, name: it.name, path: '' }, o)
    } catch (e) {
      if (!leaving.signal.aborted) notice.notify(`ファイルの取り出しに失敗しました：${messageOf(e)}`, 'error')
    } finally {
      setOpening(false)
    }
  }
  const open = (picked: Item, o?: OpenIn) => {
    const it = tree()?.files.get(picked.id)
    if (!it) return
    if (it.encrypted) notice.notify('パスワード付きのファイルは開けません', 'error')
    else if (isArchive(it)) void openNested(it, o)
    else {
      const shown = items().flatMap((x) => {
        const y = tree()?.files.get(x.id)
        return y && !y.encrypted && !isArchive(y) ? [latest(y)] : []
      })
      page.open({ s: 'entry', items: shown, index: shown.findIndex((x) => x.id === it.id) }, o)
    }
  }

  const meta = () => {
    if (opening()) return 'ファイルを取り出しています'
    const d = here()
    return d ? `${d.count} 件・${bytes(d.size)}` : ''
  }

  let scroll!: HTMLDivElement
  const body = (ready: boolean) => (
    <div class={styles.root}>
      <PageBar meta={ready ? meta() : ''}>
        <ViewTools c={c} />
        <Show when={ready && here()?.folders.length}>
          <IconButton
            icon="subfolders"
            label="サブフォルダの項目も表示"
            pressed={flat()}
            onClick={() => setFlat(!flat())}
          />
        </Show>
        <ItemSort c={c} />
      </PageBar>
      <div
        ref={(el) => {
          if (ready) scroll = el
        }}
        class={styles.main}
      >
        <div class={styles.content}>
          <Show when={ready} fallback={<EmptyState class={styles.empty} icon="box" text="内容を読み込んでいます" />}>
            <Show
              when={folders().length || nested().length || items().length}
              fallback={
                <EmptyState
                  class={styles.empty}
                  icon="box"
                  text={
                    entries().error ? `内容の読み込みに失敗しました：${messageOf(entries().error)}` : '項目がありません'
                  }
                />
              }
            >
              <Show when={folders().length || nested().length}>
                <FolderSection label="フォルダ" count={folders().length + nested().length}>
                  <For each={folders()}>
                    {(f) => (
                      <FolderCard
                        name={f.name}
                        count={f.count}
                        faces={folderFaces(f)}
                        size={c.size()}
                        onOpen={(o) => page.open({ ...props.view, path: f.id }, o)}
                      />
                    )}
                  </For>
                  <For each={nested()}>
                    {(it) => (
                      <FolderCard
                        name={it.name}
                        count={0}
                        meta={bytes(it.size)}
                        faces={[]}
                        size={c.size()}
                        icon="box"
                        onOpen={(o) => open(it, o)}
                      />
                    )}
                  </For>
                </FolderSection>
              </Show>
              <PinnedGrids
                c={c}
                pinned={[]}
                rest={items()}
                titled={folders().length + nested().length > 0}
                scroll={() => scroll}
                plain
                onOpen={open}
              />
            </Show>
          </Show>
        </div>
      </div>
    </div>
  )
  return (
    <ThumbMakingProvider value={making}>
      <Loading fallback={body(false)}>{body(true)}</Loading>
    </ThumbMakingProvider>
  )
}
