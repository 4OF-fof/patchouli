import { For, Loading, Show, createMemo, createSignal, untrack } from 'solid-js'
import { messageOf } from '../../app/notice'
import { useBackend, useLibrary } from '../../app/services'
import { ImageZoom } from '../../media/ImageZoom/ImageZoom'
import { type ArchiveFolder, type EntryItem, archiveTree, filesUnder } from '../../model/archive'
import { type Item, thumbOf } from '../../model/library'
import { bytes } from '../../model/units'
import { EmptyState, IconButton } from '@patchouli/ui'
import { FolderSection, ItemSort, PinnedGrids, ViewTools, createCollection } from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import { MissingNotice } from '../folder/MissingNotice'
import collection from '../collection/Collection.module.css'
import styles from './FolderFiles.module.css'

/** WebView がそのまま出せる画像。ファイルをサムネイルにする */
const IMAGES = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'svg'])
const FACES = 3

/** 中のフォルダのカードの表紙。画像を先に出す */
const facesOf = (f: ArchiveFolder) => {
  const all = filesUnder(f)
  const images = all.filter((it) => it.thumb)
  return (images.length ? images : all).slice(0, FACES).map((it) => ({ ...thumbOf(it, 'S'), id: undefined }))
}

const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

/** フォルダの素材の中のファイル。種類のプラグインが表示しないときに、アーカイブの中と同じ形で並べ、画像だけを大きく見られる。
 * missing は種類のプラグインがないとき。 */
export function FolderFiles(props: { item: Item; missing: boolean }) {
  const backend = useBackend()
  const { lib } = useLibrary()
  // 別の素材に移ったら、中の最初のフォルダに戻す
  const id = createMemo(() => props.item.id)
  const [path, setPath] = createSignal(() => (id(), ''))
  const [file, setFile] = createSignal<string | undefined>(() => (id(), undefined))
  // 中のファイルを書き換えると素材の更新日時が変わるので、読み直す
  const listed = createMemo(async () => {
    const at = id()
    void props.item.mtime
    try {
      return { inside: (await backend.folderInside?.(at)) ?? { files: [] } }
    } catch (error) {
      return { error }
    }
  })
  // lib は項目が変わるたびに作り直される。形式はそのたびに読み直さない
  const formats = () => untrack(() => lib().formats)
  const tree = createMemo(() => {
    const inside = listed().inside
    if (!inside) return undefined
    const t = archiveTree(
      id(),
      inside.files.map((f) => ({ path: f.path, size: f.size, encrypted: false })),
      formats(),
    )
    const stamps = new Map(inside.files.map((f) => [f.path, f.mtime]))
    if (inside.url)
      for (const it of t.files.values())
        if (IMAGES.has(it.ext)) it.thumb = inside.url(it.path, stamps.get(it.path) ?? 0)
    return t
  })
  const here = () => tree()?.folders.get(path())
  const [flat, setFlat] = createSignal(false)
  const c = createCollection({ kind: 'folder', items: () => [], facets: [], sort: 'name' })
  const files = createMemo(() => {
    const d = here()
    return d ? (flat() ? filesUnder(d) : d.files) : []
  })
  const items = createMemo(() => c.arrange(files()))
  const folders = () => (flat() ? [] : (here()?.folders ?? []))
  const open = (picked: Item) => {
    const it: EntryItem | undefined = tree()?.files.get(picked.id)
    if (it?.thumb) setFile(it.path)
  }
  const meta = () => {
    const d = here()
    return d ? `${d.count} 件・${bytes(d.size)}` : ''
  }
  const zoomed = () => {
    const f = file()
    return f && tree()?.files.get(f)?.thumb
  }

  let scroll!: HTMLDivElement
  const list = (ready: boolean) => (
    <div class={collection.root}>
      <div
        ref={(el) => {
          if (ready) scroll = el
        }}
        class={collection.main}
      >
        <div class={collection.content}>
          <Show when={props.missing}>
            <MissingNotice type={props.item.ext} detail="中のファイルを見ることだけができます。" />
          </Show>
          <div class={styles.bar}>
            <Show when={path()}>
              <IconButton icon="back" label="上のフォルダへ" onClick={() => setPath(parentOf(path()))} />
            </Show>
            <span class={styles.meta}>{ready ? meta() : ''}</span>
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
          </div>
          <Show
            when={ready}
            fallback={<EmptyState class={collection.empty} icon="box" text="内容を読み込んでいます" />}
          >
            <Show
              when={folders().length || items().length}
              fallback={
                <EmptyState
                  class={collection.empty}
                  icon="box"
                  text={
                    listed().error ? `内容の読み込みに失敗しました：${messageOf(listed().error)}` : '項目がありません'
                  }
                />
              }
            >
              <Show when={folders().length}>
                <FolderSection label="フォルダ" count={folders().length}>
                  <For each={folders()}>
                    {(f) => (
                      <FolderCard
                        name={f.name}
                        count={f.count}
                        faces={facesOf(f)}
                        size={c.size()}
                        onOpen={() => setPath(f.id)}
                      />
                    )}
                  </For>
                </FolderSection>
              </Show>
              <PinnedGrids
                c={c}
                pinned={[]}
                rest={items()}
                titled={folders().length > 0}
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
    <Show when={zoomed()} fallback={<Loading fallback={list(false)}>{list(true)}</Loading>}>
      {(src) => (
        <div class={styles.zoomRoot}>
          <ImageZoom src={src()} name={file()!.slice(file()!.lastIndexOf('/') + 1)} class={styles.zoom} />
          <IconButton class={styles.close} icon="back" label="一覧に戻る" onClick={() => setFile(undefined)} />
        </div>
      )}
    </Show>
  )
}
