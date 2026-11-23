import { createSignal } from 'solid-js'
import type { IconName } from '../../components/base/Icon/Icon'

export type ToastLevel = 'info' | 'success' | 'warning' | 'error'

export interface ToastInit {
  message: string
  level?: ToastLevel
  /** 操作を表すアイコン。省くと level のアイコンを出す */
  icon?: IconName
  action?: { label: string; run: () => void }
}

export interface ToastItem extends ToastInit {
  id: number
}

const LIMIT = 3

export function createToaster() {
  const [items, setItems] = createSignal<ToastItem[]>([])
  let seq = 0
  const show = (t: ToastInit) => {
    const id = ++seq
    setItems((list) => [...list, { ...t, id }].slice(-LIMIT))
    return id
  }
  const dismiss = (id: number) => setItems((list) => list.filter((t) => t.id !== id))
  return { items, show, dismiss }
}

export type Toaster = ReturnType<typeof createToaster>
