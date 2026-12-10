import { eachHost } from './host'

/** 最後に押したキー */
let key: KeyboardEvent | undefined

const onKeyDown = (e: KeyboardEvent) => {
  key = e
}

eachHost(({ win }) => {
  win.addEventListener('keydown', onKeyDown, true)
  return () => {
    win.removeEventListener('keydown', onKeyDown, true)
    key = undefined
  }
})

/**
 * 重ねたものを閉じて、フォーカスを開いた元に戻す前に呼ぶ。
 * Enter の keydown で閉じたとき、ボタンは続く keypress で押されるので、戻した先のボタンを同じ Enter で押させない。
 */
export function spendEnter() {
  if (key?.key === 'Enter' && key.eventPhase !== Event.NONE) key.preventDefault()
}
