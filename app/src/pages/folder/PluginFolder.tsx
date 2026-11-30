import type { JSX } from '@solidjs/web'
import { Show } from 'solid-js'
import type { Json } from '../../../plugins/sdk'
import { useBackend, useLibrary, usePlugins } from '../../app/services'
import { PluginView } from '../../media/PluginView/PluginView'
import type { Folder } from '../../model/folder'
import type { FormatInfo } from '../../plugins/types'
import type { UiApi } from '../../plugins/ui'
import { ScreenFrame, createScreenParts, opFolderOf } from '../screen/ScreenFrame'

/**
 * 拡張フォルダの詳細表示。種類を処理するプラグインのスクリプトの mount が画面全体を描き、api.folder で帯と素材の一覧を渡す。
 * mount が false を返したら onDecline を呼ぶ。
 */
export function PluginFolder(props: {
  folder: Folder
  kind: FormatInfo
  state?: Json
  tools: JSX.Element
  onDecline: () => void
}) {
  const { lib } = useLibrary()
  const backend = useBackend()
  const plugins = usePlugins()
  const id = props.folder.id
  const { ext, plugin = '', module, name } = props.kind
  const parts = createScreenParts(`screen:${plugin}`)
  const url = module && backend.uiUrl?.({ plugin, module })
  const base = backend.uiApi?.({ id, name: props.folder.name, ext }, plugin)
  const api: UiApi | undefined = base && {
    ...base,
    page: plugins.folderItemPage(plugin),
    folder: {
      info: () => {
        const f = opFolderOf(lib(), id)
        if (!f) throw new Error(`ID「${id}」のフォルダが見つかりません`)
        return f
      },
      ...(props.state !== undefined && { state: props.state }),
      onFoldersChange: parts.onFoldersChange,
      band: parts.band,
      list: parts.list,
    },
  }
  const ready = url && api ? { url, api } : undefined
  return (
    <ScreenFrame
      parts={parts}
      label={name}
      tools={props.tools}
      view={(fill) => (
        <Show when={ready}>
          {(r) => <PluginView url={r().url} api={r().api} class={fill} onDecline={props.onDecline} />}
        </Show>
      )}
    />
  )
}
