import { Show } from 'solid-js'
import { useLibrary } from '../../app/services'
import { EmptyState } from '@patchouli/ui'
import { PlainFolder } from './PlainFolder'
import type { FolderView } from '.'
import styles from '../collection/Collection.module.css'

/** フォルダ。中の項目とフォルダを並べる。 */
export function FolderPage(props: { view: FolderView }) {
  const { lib } = useLibrary()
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
      {(f) => <PlainFolder folder={f()} />}
    </Show>
  )
}
