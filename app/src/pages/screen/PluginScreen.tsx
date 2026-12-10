import { Show } from 'solid-js'
import { useBackend, useLibrary } from '../../app/services'
import { PluginView } from '../../media/PluginView/PluginView'
import { EmptyState } from '@patchouli/ui'
import { ScreenFrame, createScreen } from './ScreenFrame'
import { type ScreenView, screenOfView } from './view'
import styles from './PluginScreen.module.css'

/** プラグインが追加した画面。描画はプラグインのスクリプトが行い、ライブラリの読み取りと移動の API を渡す。 */
export function PluginScreen(props: { view: ScreenView }) {
  const { screens } = useLibrary()
  const backend = useBackend()
  const v = props.view
  const info = () => screenOfView(screens(), v)
  const url = () => {
    const s = info()
    return s && backend.uiUrl?.(s)
  }
  const { api, parts } = createScreen(v.plugin, {
    from: v.from ?? 'app',
    items: v.items,
    folder: v.folder,
    state: v.state,
  })
  return (
    <ScreenFrame
      parts={parts}
      label={info()?.label ?? '画面'}
      view={(fill) => (
        <Show
          when={url()}
          fallback={
            <EmptyState
              class={`${fill} ${styles.none}`}
              icon="plugin"
              text="この画面を追加したプラグインが有効ではありません"
            />
          }
        >
          {(u) => <PluginView url={u()} api={api} screen={v.id} class={fill} />}
        </Show>
      )}
    />
  )
}
