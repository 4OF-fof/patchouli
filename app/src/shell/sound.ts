import { createContext, onCleanup, useContext } from 'solid-js'

/** 音を出すものが、鳴っているかを知らせる先（置いているタブ）。タブの外（重ねて表示など）では知らせない。 */
const Context = createContext<(source: object, on: boolean) => void>(() => {})

export const SoundProvider = Context

/** 音を出す部品が呼ぶ。返す関数で鳴っているかを知らせる。部品が消えたら止まったとみなす。 */
export function useSound() {
  const report = useContext(Context)
  const me = {}
  onCleanup(() => report(me, false))
  return (on: boolean) => report(me, on)
}
