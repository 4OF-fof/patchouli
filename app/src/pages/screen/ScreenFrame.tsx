import { type JSX, Portal } from '@solidjs/web'
import { Show, createEffect, createMemo, createSignal } from 'solid-js'
import type { ItemList, ItemListShow, OpFolder } from '../../../plugins/sdk'
import { useLibrary } from '../../app/services'
import type { Library } from '../../model/library'
import { PageBar } from '@patchouli/frame'
import { FilterToggle, ItemSort, ViewTools, createCollection } from '../collection/collection'
import { ScreenList, itemsOf } from './ScreenList'
import styles from './ScreenFrame.module.css'

export const opFolderOf = (lib: Library, id: string): OpFolder | undefined => {
  const f = lib.folderBy.get(id)
  return (
    f && {
      id: f.id,
      name: f.name,
      type: f.type,
      parent: f.parent,
      count: lib.inPlace({ folder: f.id }).length,
    }
  )
}

/** プラグインが描く画面に渡す、帯の入れ物・本体が描く素材の一覧・フォルダの一覧の変更の知らせ。kind は一覧の表示の記録の名前。 */
export function createScreenParts(kind: string) {
  const { lib } = useLibrary()
  const band = { meta: document.createElement('span'), tools: document.createElement('span') }
  band.meta.className = styles.band
  band.tools.className = styles.band
  const el = document.createElement('div')
  el.className = styles.list
  const [shown, setShown] = createSignal<ItemListShow>()
  const listed = createMemo(() => {
    const p = shown()
    return p ? itemsOf(lib(), p) : []
  })
  const c = createCollection({ kind, items: listed, facets: ['kind', 'tag', 'age', 'state'] })
  const foldersSubs = new Set<() => void>()
  createEffect(
    () => lib().folders,
    () => {
      for (const fn of foldersSubs) fn()
    },
    { defer: true },
  )
  const list: ItemList = {
    el,
    show: (p) => setShown({ ...p, ...(p.tags && { tags: [...p.tags] }), ...(p.exts && { exts: [...p.exts] }) }),
  }
  return {
    band,
    list,
    onFoldersChange: (fn: () => void) => {
      foldersSubs.add(fn)
      return () => foldersSubs.delete(fn)
    },
    shown,
    listed,
    c,
  }
}

export type ScreenParts = ReturnType<typeof createScreenParts>

/** プラグインが描く画面の枠。帯に tools と一覧の操作を置く。view には、画面の残りを埋める class を渡す。 */
export function ScreenFrame(props: {
  parts: ScreenParts
  label: string
  tools?: JSX.Element
  view: (fill: string) => JSX.Element
}) {
  const p = props.parts
  return (
    <section class={styles.root} aria-label={props.label}>
      <PageBar meta={p.band.meta}>
        {props.tools}
        {p.band.tools}
        <Show when={p.shown()}>
          <ViewTools c={p.c} />
          <ItemSort c={p.c} />
          <FilterToggle c={p.c} />
        </Show>
      </PageBar>
      <Show when={p.shown()}>
        {(s) => (
          <Portal mount={p.list.el}>
            <ScreenList show={s()} all={p.listed()} c={p.c} />
          </Portal>
        )}
      </Show>
      {props.view(styles.fill)}
    </section>
  )
}
