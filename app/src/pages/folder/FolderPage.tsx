import { Show, createSignal } from 'solid-js'
import { useBackend, useLibrary } from '../../app/services'
import { type Folder, extensionOf, folderKind } from '../../model/folder'
import { usePage } from '../../shell/page'
import { Button, EmptyState } from '@patchouli/ui'
import { PlainFolder } from './PlainFolder'
import { PluginFolder } from './PluginFolder'
import type { FolderView } from '.'
import styles from '../collection/Collection.module.css'

/** フォルダ。中の項目とフォルダを並べる。拡張フォルダは種類を処理するプラグインの詳細表示を開き、
 * 素材の一覧を選んだときと詳細表示がないときは、印のないフォルダと同じページを出す。 */
export function FolderPage(props: { view: FolderView }) {
  const { lib } = useLibrary()
  const backend = useBackend()
  const page = usePage()
  const [declined, setDeclined] = createSignal<string>()
  const folder = () => lib().folderBy.get(props.view.id)
  const kindOf = (f: Folder) => {
    const type = extensionOf(f)
    if (!type || props.view.list || declined() === f.id || !backend.uiApi || !backend.uiUrl) return undefined
    const k = folderKind(lib().formats, type)
    return k?.module ? k : undefined
  }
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
        <Show when={kindOf(f())} keyed fallback={<PlainFolder folder={f()} list={props.view.list} />}>
          {(k) => (
            <PluginFolder
              folder={f()}
              kind={k}
              state={props.view.state}
              onDecline={() => setDeclined(f().id)}
              tools={
                <Button
                  variant="quiet"
                  icon="project"
                  onClick={() => page.open({ s: 'folder', id: f().id, list: true })}
                >
                  素材の一覧
                </Button>
              }
            />
          )}
        </Show>
      )}
    </Show>
  )
}
