import { createSignal } from 'solid-js'
import type { IconName } from '../Icon/Icon'

export type ToastLevel = 'info' | 'success' | 'warning' | 'error'

export interface ToastInit {
  message: string
  level?: ToastLevel
  /** 操作を表すアイコン。省くと level のアイコンを出す */
  icon?: IconName
  action?: { label: string; run: () => void }
  /** action を押さずに消えたとき。閉じるボタン・時間切れ・新しい通知に押し出されたときに呼ぶ */
  onExpire?: () => void
}

export interface ToastItem extends ToastInit {
  id: number
}

const LIMIT = 3

export function createToaster() {
  const [items, setItems] = createSignal<ToastItem[]>([])
  // 書き込みはまとめて反映されるので、続けて出したときに前の分を読み落とさないよう手元にも持つ
  let list: ToastItem[] = []
  let seq = 0
  const show = (t: ToastInit) => {
    const id = ++seq
    const all = [...list, { ...t, id }]
    list = all.slice(-LIMIT)
    setItems(list)
    for (const out of all.slice(0, -LIMIT)) out.onExpire?.()
    return id
  }
  /** acted は action を押して消したとき */
  const dismiss = (id: number, acted = false) => {
    const t = list.find((x) => x.id === id)
    if (!t) return
    list = list.filter((x) => x !== t)
    setItems(list)
    if (!acted) t.onExpire?.()
  }
  return { items, show, dismiss }
}

export type Toaster = ReturnType<typeof createToaster>
