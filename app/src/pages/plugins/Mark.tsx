import { Show } from 'solid-js'
import { iconIn } from '../../plugins/icons'
import type { PluginStatus } from '../../plugins/types'
import { Icon } from '@patchouli/ui'
import { markColor, markOf } from './format'

/** プラグインの印。icon があればそのアイコンを、なければ名前の頭文字を色付きの四角に入れる。四角の大きさは class で決める */
export function Mark(props: { plugin: PluginStatus; class: string; size: number }) {
  const icon = () => iconIn(props.plugin.icons, props.plugin.icon)
  return (
    <span class={props.class} style={{ background: markColor(props.plugin) }} aria-hidden="true">
      <Show when={icon()} fallback={markOf(props.plugin.name)}>
        {(i) => <Icon name={i()} size={props.size} />}
      </Show>
    </span>
  )
}
