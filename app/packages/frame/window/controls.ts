import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { Window as TauriWindow } from '@tauri-apps/api/window'
import { type Accessor, createContext, createSignal, onCleanup, useContext } from 'solid-js'
import { isElement } from '@patchouli/ui'

export interface WindowControls {
  maximized: Accessor<boolean>
  onMinimize: () => void
  onToggleMaximize: () => void
  onClose: () => void
}

const WindowContext = createContext<WindowControls | null>(null)
/** OS の枠を外した本体の窓のボタン。Web では渡さない。 */
export const WindowProvider = WindowContext
export const useWindowControls = () => useContext(WindowContext)

/** 次の起動でページが描かれるまでウィンドウに塗る色を覚えてもらう。 */
export function rememberBackground(color: string) {
  if (isTauri()) void invoke('set_window_background', { color })
}

/** window.open で開いた窓の label を待っているもの。デスクトップでは、開いた順に label が届く。 */
const waiting: ((label: string) => void)[] = []

/** 別のウィンドウの label を受け取り始める。窓を開く前から聞いておかないと、取りこぼす。 */
export function watchPopouts() {
  if (!isTauri()) return () => {}
  const stop = listen<string>('popout', (e) => waiting.shift()?.(e.payload))
  return () => void stop.then((f) => f())
}

/** これから window.open で開く窓の、Tauri の窓。デスクトップでなければ undefined。 */
export function nextPopout(): Promise<TauriWindow | null> | undefined {
  if (!isTauri()) return undefined
  return new Promise<string>((r) => waiting.push(r)).then((label) => TauriWindow.getByLabel(label))
}

/** 別のウィンドウの、窓のボタンと、帯などの空きでのドラッグ。 */
export function createPopoutControls(of: Promise<TauriWindow | null>) {
  const [maximized, setMaximized] = createSignal(false)
  let w: TauriWindow | null = null
  let stopped = false
  let stop: (() => void) | undefined
  void of.then(async (x) => {
    w = x
    if (!x || stopped) return
    const check = () => void x.isMaximized().then(setMaximized)
    check()
    const un = await x.onResized(check)
    if (stopped) un()
    else stop = un
  })
  onCleanup(() => {
    stopped = true
    stop?.()
  })
  const controls: WindowControls = {
    maximized,
    onMinimize: () => void w?.minimize(),
    onToggleMaximize: () => void w?.toggleMaximize(),
    onClose: () => void w?.close(),
  }
  /** data-tauri-drag-region を付けた所を押したら窓を動かし、2 度押したら最大化を切り替える。 */
  const onDragRegion = (e: MouseEvent) => {
    if (e.button !== 0 || !isElement(e.target) || !e.target.hasAttribute('data-tauri-drag-region')) return
    if (e.detail === 2) void w?.toggleMaximize()
    else void w?.startDragging()
  }
  return { controls, onDragRegion }
}
