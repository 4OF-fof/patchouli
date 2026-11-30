import { For, Loading, Show, createMemo, createSignal, onCleanup, untrack } from 'solid-js'
import { messageOf } from '../../app/notice'
import { useBackend, useLibrary } from '../../app/services'
import { ImageZoom } from '../../media/ImageZoom/ImageZoom'
import { type ArchiveFolder, type EntryItem, archiveTree, filesUnder } from '../../model/archive'
import { type Folder, extensionOf, folderScreen } from '../../model/folder'
import { type Item, thumbOf } from '../../model/library'
import { bytes } from '../../model/units'
import { PageBar } from '@patchouli/frame'
import { usePage } from '../../shell/page'
import { Button, EmptyState, IconButton } from '@patchouli/ui'
import { FolderSection, ItemSort, PinnedGrids, ViewTools, createCollection } from '../collection/collection'
import { FolderCard } from '../collection/FolderCard'
import { ProjectPage } from '../project/ProjectPage'
import { PluginScreen } from '../screen/PluginScreen'
import { MissingNotice } from './MissingNotice'
import { PlainFolder } from './PlainFolder'
import type { FolderView } from '.'
import styles from '../collection/Collection.module.css'
import own from './FolderPage.module.css'

/** WebView がそのまま出せる画像。ファイルをサムネイルにする */
const IMAGES = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'svg'])
const FACES = 3

/** 中のフォルダのカードの表紙。画像を先に出す */
const facesOf = (f: ArchiveFolder) => {
  const all = filesUnder(f)
  const images = all.filter((it) => it.thumb)
  return (images.length ? images : all).slice(0, FACES).map((it) => ({ ...thumbOf(it, 'S'), id: undefined }))
}

/** フォルダ。印のないフォルダは中の項目とフォルダを、プロジェクトは概要と中の項目を並べる。
 * 拡張フォルダは種類を受け持つプラグインの画面を開き、画面がなければ、中を素材として扱うものはプロジェクトと同じページを、
 * ほかは中のファイルを見るだけの一覧を出す。 */
export function FolderPage(props: { view: FolderView }) {
  const { lib, screens } = useLibrary()
  const page = usePage()
  const folder = () => lib().folderBy.get(props.view.id)
  return (
    <Show
      when={folder()}
      fallback={
        <div class={styles.root}>
          <EmptyState class={styles.empty} icon="warning" text="フォルダが見つかりません" />
        </div>
      }
    >
      {(f) => (
        <Show
          when={extensionOf(f())}
          keyed
          fallback={
            <Show when={f().type === null} fallback={<ProjectPage id={f().id} editing={!!props.view.editing} />}>
              <PlainFolder folder={f()} />
            </Show>
          }
        >
          {(type) => (
            <Show
              when={!props.view.list && folderScreen(screens(), type)}
              keyed
              fallback={
                <Show when={f().assets} fallback={<Files view={props.view} folder={f()} />}>
                  <ProjectPage id={f().id} editing={false} />
                </Show>
              }
            >
              {(s) => (
                <PluginScreen
                  view={{ s: 'screen', plugin: s.plugin, id: s.id }}
                  folder={props.view.id}
                  state={props.view.state}
                  tools={
                    <Show when={f().assets}>
                      <Button
                        variant="quiet"
                        icon="project"
                        onClick={() => page.open({ s: 'folder', id: f().id, list: true })}
                      >
                        素材の一覧
                      </Button>
                    </Show>
                  }
                />
              )}
            </Show>
          )}
        </Show>
      )}
    </Show>
  )
}

/** プラグインがないときの中身。アーカイブの中と同じ形で並べ、画像だけを大きく見られる。 */
function Files(props: { view: FolderView; folder: Folder }) {
  const page = usePage()
  const backend = useBackend()
  const { lib } = useLibrary()
  const url = (path: string, stamp: number) => backend.folders?.url(props.folder.name, path, stamp)
  const [version, setVersion] = createSignal(0)
  onCleanup(
    backend.onFolderFiles?.((ids) => {
      if (ids.includes(props.view.id)) setVersion((v) => v + 1)
    }) ?? (() => {}),
  )
  const listed = createMemo(async () => {
    version()
    try {
      return { list: (await backend.folders?.files(props.view.id)) ?? [] }
    } catch (error) {
      return { error }
    }
  })
  // lib は項目が変わるたびに作り直される。形式はそのたびに読み直さない
  const formats = () => untrack(() => lib().formats)
  const tree = createMemo(() => {
    const list = listed().list
    if (!list) return undefined
    const t = archiveTree(
      props.view.id,
      list.map((f) => ({ path: f.path, size: f.size, encrypted: false })),
      formats(),
    )
    const stamps = new Map(list.map((f) => [f.path, f.mtime]))
    for (const it of t.files.values()) if (IMAGES.has(it.ext)) it.thumb = url(it.path, stamps.get(it.path) ?? 0)
    return t
  })
  const here = () => tree()?.folders.get(props.view.path ?? '')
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
    if (it?.thumb) page.open({ ...props.view, file: it.path })
  }
  const meta = () => {
    const d = here()
    return d ? `${d.count} 件・${bytes(d.size)}` : ''
  }

  let scroll!: HTMLDivElement
  const list = (ready: boolean) => (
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
          <MissingNotice type={props.folder.type ?? ''} detail="中のファイルを見ることだけができます。" />
          <Show when={ready} fallback={<EmptyState class={styles.empty} icon="box" text="内容を読み込んでいます" />}>
            <Show
              when={folders().length || items().length}
              fallback={
                <EmptyState
                  class={styles.empty}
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
                        onOpen={() => page.open({ s: 'folder', id: props.view.id, path: f.id })}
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
    <Show when={props.view.file} fallback={<Loading fallback={list(false)}>{list(true)}</Loading>}>
      {(file) => (
        <div class={own.zoomRoot}>
          <Show when={url(file(), props.folder.mtime)}>
            {(src) => <ImageZoom src={src()} name={file().slice(file().lastIndexOf('/') + 1)} class={own.zoom} />}
          </Show>
        </div>
      )}
    </Show>
  )
}
