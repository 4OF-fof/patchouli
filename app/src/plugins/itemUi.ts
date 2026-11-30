import { createContext, useContext } from 'solid-js'
import type { ItemUiHost } from './types'

const Host = createContext<ItemUiHost>({})

export const ItemUiProvider = Host
export const useItemUi = () => useContext(Host)
