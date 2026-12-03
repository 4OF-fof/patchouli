import { type Accessor, Show, createContext, useContext } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'
import { IconButton } from '@patchouli/ui'

export interface BandSlots {
  meta: Accessor<HTMLElement | undefined>
  tools: Accessor<HTMLElement | undefined>
  /** 情報の列の開閉ボタンの行き先と、付ける class。省くと tools の先頭に置く */
  info?: { at: Accessor<HTMLElement | undefined>; class?: string }
}

const Context = createContext<BandSlots | null>(null)

/** page が PageBar で帯に置くものの行き先。タブでは帯が、重ねて表示では Peek が渡す。 */
export const BandSlotsProvider = Context

/** page の右に開く情報の列 */
export interface PageInfo {
  shown: boolean
  onToggle: () => void
}

export interface PageBarProps {
  /** 見出しの横に置く件数や、項目のピン留め */
  meta?: JSX.Element
  /** 情報の列を持つ page のとき。帯のない重ねて表示でも、開閉のボタンを出す */
  info?: PageInfo
  /** 帯の右端に置く操作 */
  children?: JSX.Element
}

/** page が自分の帯に置くもの。帯のない所（重ねて表示など）では、情報の列の開閉のほかは出さない。 */
export function PageBar(props: PageBarProps) {
  const slots = useContext(Context)
  const toggle = (cls?: string) => (
    <Show when={props.info}>
      {(info) => (
        <IconButton
          class={cls}
          icon="info"
          label="情報を表示"
          keys="I"
          pressed={info().shown}
          onClick={() => info().onToggle()}
        />
      )}
    </Show>
  )
  return (
    <>
      <Show when={slots?.meta()}>{(el) => <Portal mount={el()}>{props.meta}</Portal>}</Show>
      <Show when={slots?.tools()}>
        {(el) => (
          <Portal mount={el()}>
            {!slots?.info && toggle()}
            {props.children}
          </Portal>
        )}
      </Show>
      <Show when={slots?.info?.at()}>{(el) => <Portal mount={el()}>{toggle(slots?.info?.class)}</Portal>}</Show>
    </>
  )
}
