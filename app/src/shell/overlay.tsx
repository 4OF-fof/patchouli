import { type Accessor, createContext, createSignal, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'
import {
  ConfirmDialog,
  type Host,
  HostProvider,
  Menu,
  type MenuEntry,
  ToastArea,
  type ToastInit,
  createToaster,
  useHost,
} from '@patchouli/ui'
import { Presence } from '@patchouli/motion'

export interface MenuRequest {
  label: string
  items: MenuEntry[]
  /** 右クリックした位置など、要素のない場所に出すとき */
  at?: { x: number; y: number }
  /** 開いたボタン。押し直すと閉じる */
  anchor?: Element
}

export interface ConfirmRequest {
  title: string
  description: string
  confirmLabel: string
  danger?: boolean
}

/** 呼んだ page の窓に出すため、窓も一緒に持つ。 */
interface Shown<T> {
  req: T
  host: Accessor<Host>
}

export function createOverlay() {
  const [menu, setMenu] = createSignal<Shown<MenuRequest>>()
  const [confirm, setConfirm] = createSignal<Shown<ConfirmRequest> & { resolve: (ok: boolean) => void }>()
  const toaster = createToaster()
  return { menu, setMenu, confirm, setConfirm, toaster }
}

export type OverlayState = ReturnType<typeof createOverlay>

const Context = createContext<OverlayState | undefined>(undefined)

export const OverlayProvider = Context

/** 確定したら true。キャンセルしたときと、ほかの確認に置き換わったときは false */
export const confirmOn = (s: OverlayState, req: ConfirmRequest, host: Accessor<Host>) =>
  new Promise<boolean>((resolve) => {
    s.confirm()?.resolve(false)
    s.setConfirm({ req, host, resolve })
  })

/** メニュー・確認・通知を出す。描くのは骨組みの OverlayHost。 */
export function useOverlay() {
  const s = useContext(Context)
  if (!s) throw new Error('OverlayProvider が置かれていません')
  const host = useHost()
  return {
    menu: (req: MenuRequest) => s.setMenu({ req, host }),
    confirm: (req: ConfirmRequest) => confirmOn(s, req, host),
    toast: (t: ToastInit) => s.toaster.show(t),
  }
}

export interface OverlayHostProps {
  state: OverlayState
  /** 通知を上端の中央に出す、帯の下の本体。通知が増えたときに読み直す。省くと窓の上端の中央 */
  toastAnchor?: Element
  /** 閉じるまで残す知らせ。通知の列の先頭に並べる */
  notices?: JSX.Element
}

export function OverlayHost(props: OverlayHostProps) {
  return (
    <>
      <Presence when={props.state.menu()} keyed>
        {(m) => (
          <HostProvider value={m.host}>
            <Menu
              open
              label={m.req.label}
              items={m.req.items}
              at={m.req.at}
              anchor={m.req.anchor}
              onClose={() => {
                if (props.state.menu() === m) props.state.setMenu(undefined)
              }}
            />
          </HostProvider>
        )}
      </Presence>
      <Presence when={props.state.confirm()} keyed>
        {(c) => (
          <HostProvider value={c.host}>
            <ConfirmDialog
              open
              title={c.req.title}
              description={c.req.description}
              confirmLabel={c.req.confirmLabel}
              danger={c.req.danger}
              onConfirm={() => c.resolve(true)}
              onClose={() => {
                // 確定したときも onConfirm より先に呼ばれるので、取り消しは確定のあとに回す
                queueMicrotask(() => c.resolve(false))
                if (props.state.confirm() === c) props.state.setConfirm(undefined)
              }}
            />
          </HostProvider>
        )}
      </Presence>
      <ToastArea
        toasts={props.state.toaster.items()}
        onDismiss={(id, acted) => props.state.toaster.dismiss(id, acted)}
        anchor={props.toastAnchor}
      >
        {props.notices}
      </ToastArea>
    </>
  )
}
