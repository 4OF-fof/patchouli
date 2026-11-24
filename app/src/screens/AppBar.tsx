import {
  type Accessor,
  Loading,
  Show,
  createContext,
  createEffect,
  createSignal,
  latest,
  omit,
  refresh,
  useContext,
} from 'solid-js'
import type { JSX } from '@solidjs/web'
import type { LibraryActions } from '../backend/types'
import { LibrariesDialog } from '../components/dialog/LibrariesDialog/LibrariesDialog'
import { loadOn } from '../shell/search/query'
import styles from './AppBar.module.css'

export interface AppBarProps {
  onChooseLibrary?: () => void | Promise<void>
  libraries?: LibraryActions
  onReopen?: () => void
  /** 値が変わるたびにライブラリのダイアログを開く */
  request?: object
}

const BarToolsContext = createContext<Accessor<HTMLElement | undefined>>(() => undefined)
export const BarToolsProvider = BarToolsContext
/** 画面のボタンを、いまの場所の行に出すときの置き場。タブの外（Peek など）では undefined。 */
export const useBarTools = () => useContext(BarToolsContext)

/** バーのボタン。画面がバーに足すボタンも、これで見た目をそろえる。 */
export function BarButton(props: JSX.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; tip?: string }) {
  const rest = omit(props, 'label', 'tip', 'children')
  return (
    <button type="button" class={styles.ib} aria-label={props.label} data-tip={props.tip ?? props.label} {...rest}>
      {props.children}
    </button>
  )
}

type Read = <T>(r: () => T) => T | undefined

/** ライブラリのダイアログ。 */
export function AppBar(props: AppBarProps) {
  const [open, setOpen] = createSignal(false)
  createEffect(
    () => props.request,
    (r) => {
      if (r) setOpen(true)
    },
  )
  const close = () => setOpen(false)
  const known = loadOn(
    () => open() && props.libraries,
    (l) => l.list(),
  )
  const librariesDialog = (read: Read) => (
    <LibrariesDialog
      libraries={read(known)}
      onOpen={
        props.libraries &&
        (async (path) => {
          await props.libraries!.switch(path)
          props.onReopen?.()
        })
      }
      onForget={
        props.libraries &&
        (async (path) => {
          await props.libraries!.forget(path)
          await refresh(known)
        })
      }
      onChoose={props.onChooseLibrary && (async () => props.onChooseLibrary!())}
      onClose={close}
    />
  )

  return (
    <Show when={open()}>
      <Loading fallback={librariesDialog(() => undefined)}>{librariesDialog(latest)}</Loading>
    </Show>
  )
}
