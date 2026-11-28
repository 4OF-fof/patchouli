import { createEffect, createSignal } from 'solid-js'
import { Portal } from '@solidjs/web'
import { coverPage } from '../../media/WebPage/layer'
import { useHost } from '../../window/host'
import { place } from '../Popover/place'
import { msOf } from '@patchouli/motion'
import styles from './Tooltip.module.css'

const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta'])

const tipOf = (n: EventTarget | null) => (n instanceof Element ? (n.closest('[data-tip]') ?? undefined) : undefined)

/**
 * data-tip を持つ要素にカーソルを合わせるかキーボードでフォーカスすると、その文言を要素の下に出す。
 * プラグインの画面の要素にも出すため、要素ごとに部品を置かず、窓ごとに 1 つ置いて委譲で拾う。
 */
export function TooltipHost() {
  const host = useHost()
  const [tip, setTip] = createSignal<{ text: string; target: Element }>()
  // 閉じる動きのあいだも文言を残す
  const [label, setLabel] = createSignal('')
  let el!: HTMLDivElement
  let over: Element | undefined
  let muted: Element | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const hide = () => {
    clearTimeout(timer)
    setTip(undefined)
  }
  const later = (t: Element) => {
    clearTimeout(timer)
    timer = setTimeout(
      () => {
        const text = t.getAttribute('data-tip')
        if (!text || !t.isConnected) return
        setLabel(text)
        setTip({ text, target: t })
      },
      msOf(t, '--delay-tooltip'),
    )
  }

  const onOver = (e: PointerEvent) => {
    const t = tipOf(e.target)
    if (t === over) return
    hide()
    over = t
    if (t !== muted) muted = undefined
    if (t && !muted && e.pointerType !== 'touch') later(t)
  }
  const onOut = (e: PointerEvent) => {
    if (e.relatedTarget) return
    hide()
    over = undefined
  }
  const onFocusIn = (e: FocusEvent) => {
    const t = tipOf(e.target)
    if (t && e.target instanceof Element && e.target.matches(':focus-visible')) later(t)
  }
  const onFocusOut = (e: FocusEvent) => {
    if (tipOf(e.target) !== over) hide()
  }
  // 押したり打ったりしたら消し、離れるまで出し直さない
  const mute = () => {
    hide()
    muted = over
  }
  const onKey = (e: KeyboardEvent) => {
    if (!MODIFIERS.has(e.key)) mute()
  }

  createEffect(host, ({ doc, win }) => {
    doc.addEventListener('pointerover', onOver)
    doc.addEventListener('pointerout', onOut)
    doc.addEventListener('focusin', onFocusIn)
    doc.addEventListener('focusout', onFocusOut)
    doc.addEventListener('pointerdown', mute, true)
    doc.addEventListener('keydown', onKey, true)
    doc.addEventListener('wheel', mute, { capture: true, passive: true })
    win.addEventListener('scroll', hide, { capture: true, passive: true })
    win.addEventListener('blur', mute)
    return () => {
      clearTimeout(timer)
      doc.removeEventListener('pointerover', onOver)
      doc.removeEventListener('pointerout', onOut)
      doc.removeEventListener('focusin', onFocusIn)
      doc.removeEventListener('focusout', onFocusOut)
      doc.removeEventListener('pointerdown', mute, true)
      doc.removeEventListener('keydown', onKey, true)
      doc.removeEventListener('wheel', mute, true)
      win.removeEventListener('scroll', hide, true)
      win.removeEventListener('blur', mute)
    }
  })

  createEffect(tip, (t) => {
    if (el.matches(':popover-open')) el.hidePopover()
    if (!t) return
    el.showPopover()
    const win = el.ownerDocument.defaultView ?? window
    const p = place(
      el.getBoundingClientRect(),
      t.target.getBoundingClientRect(),
      {
        width: win.innerWidth,
        height: win.innerHeight,
      },
      { side: 'bottom', align: 'center', gap: 6 },
    )
    el.style.left = `${p.left}px`
    el.style.top = `${p.top}px`
  })

  return (
    <Portal mount={host().doc.body}>
      <div
        ref={(e) => {
          el = e
          if (host().main) coverPage(e)
        }}
        popover="manual"
        role="tooltip"
        class={styles.root}
      >
        {label()}
      </div>
    </Portal>
  )
}
