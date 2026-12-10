import type { JSX } from '@solidjs/web'
import { Show } from 'solid-js'
import type { Json } from '../../../plugins/sdk'
import { useBackend } from '../../app/services'
import { PluginView } from '../../media/PluginView/PluginView'
import type { Folder } from '../../model/folder'
import type { ScreenInfo } from '../../plugins/types'
import { ScreenFrame, createScreen } from '../screen/ScreenFrame'

/** 拡張フォルダの詳細表示。種類を処理するプラグインの画面（screens の folder）が画面全体を描き、api.entry().folder で開いたフォルダを渡す。 */
export function PluginFolder(props: { folder: Folder; screen: ScreenInfo; state?: Json; tools: JSX.Element }) {
  const backend = useBackend()
  const s = props.screen
  const { api, parts } = createScreen(s.plugin, { from: 'folder', folder: props.folder.id, state: props.state })
  const url = backend.uiUrl?.(s)
  return (
    <ScreenFrame
      parts={parts}
      label={s.label}
      tools={props.tools}
      view={(fill) => <Show when={url}>{(u) => <PluginView url={u()} api={api} screen={s.id} class={fill} />}</Show>}
    />
  )
}
