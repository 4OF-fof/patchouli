import { createSignal } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { startDrag } from '@patchouli/ui'
import { clampSide, prefs, setPrefs } from '../../model/prefs'
import styles from './SideColumn.module.css'

// 境目を動かしているあいだの幅。設定には離したときに書く
const [dragged, setDragged] = createSignal<number>()

/**
 * page の右に置く列。情報の列とプラグインのペインはどれもこの列に出し、幅を共通にする。
 * 左の境目をドラッグして幅を変え、離したら設定に保存する。Esc でやめると元に戻す
 */
export function SideColumn(props: { label: string; class?: string; children: JSX.Element }) {
  const width = () => dragged() ?? prefs().sideWidth
  const drag = (e: PointerEvent) => {
    e.preventDefault()
    const from = e.clientX
    const start = width()
    startDrag(e, {
      slop: 0,
      perFrame: true,
      escape: true,
      move: (m) => setDragged(clampSide(start + from - m.clientX)),
      end: (up) => {
        const w = dragged()
        if (up && w !== undefined) setPrefs({ sideWidth: w })
        setDragged(undefined)
      },
    })
  }
  return (
    <aside class={[styles.root, props.class]} style={{ width: `${width()}px` }} aria-label={props.label}>
      <div class={styles.seam} role="separator" aria-orientation="vertical" aria-label="列の幅" onPointerDown={drag} />
      {props.children}
    </aside>
  )
}
