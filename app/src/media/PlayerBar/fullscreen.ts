import { createSignal } from 'solid-js'
import { useDocumentEvent, useHost } from '@patchouli/ui'

/** target を全画面にする切り替えと、いま全画面かどうか。 */
export function useFullscreen(target: () => HTMLElement | undefined) {
  const host = useHost()
  const [full, setFull] = createSignal(!!host().doc.fullscreenElement)
  useDocumentEvent('fullscreenchange', () => setFull(!!host().doc.fullscreenElement))
  const toggle = () => {
    const el = target()
    if (!el) return
    if (el.ownerDocument.fullscreenElement) void el.ownerDocument.exitFullscreen()
    else void el.requestFullscreen().catch(() => undefined)
  }
  return { full, toggle }
}
