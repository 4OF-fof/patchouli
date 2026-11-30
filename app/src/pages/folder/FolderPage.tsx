import { Show } from 'solid-js'
import { useLibrary } from '../../app/services'
import { extensionOf, folderScreen } from '../../model/folder'
import { usePage } from '../../shell/page'
import { Button, EmptyState } from '@patchouli/ui'
import { ProjectPage } from '../project/ProjectPage'
import { PluginScreen } from '../screen/PluginScreen'
import { PlainFolder } from './PlainFolder'
import type { FolderView } from '.'
import styles from '../collection/Collection.module.css'

/** フォルダ。印のないフォルダは中の項目とフォルダを、プロジェクトは概要と中の項目を並べる。
 * 拡張フォルダは種類を受け持つプラグインの画面を開き、画面がなければプロジェクトと同じページを出す。 */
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
              fallback={<ProjectPage id={f().id} editing={false} />}
            >
              {(s) => (
                <PluginScreen
                  view={{ s: 'screen', plugin: s.plugin, id: s.id }}
                  folder={props.view.id}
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
      )}
    </Show>
  )
}
