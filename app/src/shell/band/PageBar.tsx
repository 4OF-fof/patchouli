import { type Accessor, Show, createContext, useContext } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'

export interface BandSlots {
  meta: Accessor<HTMLElement | undefined>
  tools: Accessor<HTMLElement | undefined>
}

const Context = createContext<BandSlots | undefined>(undefined)

/** page が PageBar で帯に置くものの行き先。タブごとに帯が渡す。 */
export const BandSlotsProvider = Context

export interface PageBarProps {
  /** 見出しの横に置く件数など */
  meta?: JSX.Element
  /** 帯の右端に置く操作 */
  children?: JSX.Element
}

/** page が自分の帯に置くもの。帯のない所（重ねて表示など）では何も出さない。 */
export function PageBar(props: PageBarProps) {
  const slots = useContext(Context)
  return (
    <>
      <Show when={slots?.meta()}>{(el) => <Portal mount={el()}>{props.meta}</Portal>}</Show>
      <Show when={slots?.tools()}>{(el) => <Portal mount={el()}>{props.children}</Portal>}</Show>
    </>
  )
}
