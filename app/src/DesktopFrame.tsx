import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { DesktopWindow } from '@patchouli/frame'
import { flush } from './model/persist'

/** デスクトップの窓。閉じるときとトレイから終えるときは、待っている書き込みを終えてから閉じる。 */
export function DesktopFrame(props: { children: JSX.Element }) {
  onSettled(() => {
    // ハンドラが終わると、窓が閉じる
    const closing = getCurrentWindow().onCloseRequested(() => flush())
    const quitting = listen('app-quit', async () => {
      await flush()
      await invoke('quit_app')
    })
    return () => {
      void closing.then((f) => f())
      void quitting.then((f) => f())
    }
  })
  return <DesktopWindow>{props.children}</DesktopWindow>
}
