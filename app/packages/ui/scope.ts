import { type Accessor, createContext, useContext } from 'solid-js'

const ActiveContext = createContext<Accessor<boolean>>(() => true)
const ShownContext = createContext<Accessor<boolean>>(() => true)
const SeenContext = createContext<Accessor<boolean>>(() => true)

/** 置いた所の画面を、いま操作しているか。タブの画面では、操作しているタブのときだけ true。 */
export const ActiveProvider = ActiveContext
export const useActive = () => useContext(ActiveContext)

/** 置いた所の画面が、いま見えているか。分割したときは、操作していないペインも見えている。 */
export const ShownProvider = ShownContext
export const useShown = () => useContext(ShownContext)

/** 置いた所の画面が、一度でも見えたか。裏のタブで開いた画面で、大きさや再生を見えてから決めるものを待つのに使う。 */
export const SeenProvider = SeenContext
export const useSeen = () => useContext(SeenContext)
