import { usePlugins } from '../../app/services'
import { missingText, splitType } from '../../model/folder'
import { Button, Icon } from '@patchouli/ui'
import styles from './MissingNotice.module.css'

/** 拡張フォルダの種類を受け持つ画面がないことを知らせる帯。detail はできることの説明。 */
export function MissingNotice(props: { type: string; detail: string; class?: string }) {
  const plugins = usePlugins()
  const plugin = () => plugins.pluginOf(splitType(props.type).plugin)
  return (
    <div class={[styles.notice, props.class]} role="status">
      <Icon name="warning" size={16} class={styles.icon} />
      <span class={styles.text}>
        {missingText(props.type, plugin())}。{props.detail}
      </span>
      <Button size="sm" variant="quiet" onClick={() => plugins.openPlugins(plugin())}>
        プラグインのページへ
      </Button>
    </div>
  )
}
