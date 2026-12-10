import type { View } from '../../app/view'
import type { ScreenInfo } from '../../plugins/types'
import type { MenuAction } from '@patchouli/ui'

/** フォルダの右クリックメニューに足す、プラグインの画面（screens の folderMenu）を開く項目。 */
export const folderMenuItems = (screens: ScreenInfo[], folder: string, open: (v: View) => void): MenuAction[] =>
  screens.flatMap((s): MenuAction[] =>
    s.folderMenu
      ? [
          {
            label: s.folderMenu,
            icon: s.icon,
            onSelect: () => open({ s: 'screen', plugin: s.plugin, id: s.id, from: 'menu', folder }),
          },
        ]
      : [],
  )
