import { createContext, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'
import type { Tab } from '../app/view'
import { usePage } from '../shell/page'
import type { View } from '.'

type Draw = (v: View, tab: Tab | undefined) => JSX.Element

const Context = createContext<Draw>(() => undefined)

/** 新しい page を作るまで、App の今の画面を描く。page を作り直したら、その種類は App から消す。 */
export const LegacyProvider = Context

export function LegacyPage(props: { view: View }) {
  return useContext(Context)(props.view, usePage().tab)
}
