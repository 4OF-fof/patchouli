import { getCurrentWindow } from '@tauri-apps/api/window'
import { createSignal, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { WindowProvider } from './controls'

/** WebView の標準のメニューは出さない。メニューを出したい所では、使う側が自分で出す。 */
const noMenu = (e: MouseEvent) => e.preventDefault()

/** デスクトップの本体の窓。OS の枠を外しているので、Frame が画面の右上に窓のボタンを置けるよう、窓の操作を渡す。 */
export function DesktopWindow(props: { children: JSX.Element }) {
  const win = getCurrentWindow()
  const [maximized, setMaximized] = createSignal(false)
  const check = () => void win.isMaximized().then(setMaximized)
  onSettled(() => {
    check()
    const stop = win.onResized(check)
    document.addEventListener('contextmenu', noMenu)
    return () => {
      void stop.then((f) => f())
      document.removeEventListener('contextmenu', noMenu)
    }
  })
  return (
    <WindowProvider
      value={{
        maximized,
        onMinimize: () => void win.minimize(),
        onToggleMaximize: () => void win.toggleMaximize(),
        onClose: () => void win.close(),
      }}
    >
      {props.children}
    </WindowProvider>
  )
}
