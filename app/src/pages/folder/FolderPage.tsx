import { Show } from 'solid-js'
import { useBackend, useLibrary } from '../../app/services'
import { type Folder, extensionOf } from '../../model/folder'
import { usePage } from '../../shell/page'
import { Button, EmptyState } from '@patchouli/ui'
import { PlainFolder } from './PlainFolder'
import { PluginFolder } from './PluginFolder'
import type { FolderView } from '.'
import styles from '../collection/Collection.module.css'

/** フォルダ。中の項目とフォルダを並べる。拡張フォルダは種類を処理するプラグインの画面を開き、
 * 素材の一覧を選んだときと画面がないときは、印のないフォルダと同じページを出す。 */
export function FolderPage(props: { view: FolderView }) {
  const { lib, screens } = useLibrary()
  const backend = useBackend()
  const page = usePage()
  const folder = () => lib().folderBy.get(props.view.id)
  const screenOf = (f: Folder) => {
    const type = extensionOf(f)
    if (!type || props.view.list || !backend.uiUrl) return undefined
    return screens().find((s) => s.folder === type)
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
        <Show when={screenOf(f())} keyed fallback={<PlainFolder folder={f()} list={props.view.list} />}>
          {(s) => (
            <PluginFolder
              folder={f()}
              screen={s}
              state={props.view.state}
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
