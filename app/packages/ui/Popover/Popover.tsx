import { createContext, createEffect, omit, onSettled, useContext } from 'solid-js'
import { type JSX, Portal } from '@solidjs/web'
import { isHTMLElement, isNode } from '../dom'
import { coverLayer, useHost } from '../host'
import { useLeaving } from '@patchouli/motion'
import { type Align, type Side, place } from './place'
import styles from './Popover.module.css'

/** モーダルのダイアログの中では、ダイアログの外の要素を操作できない。中で開くポップオーバーはその場に置く。 */
export const InLayer = createContext(false)

export interface PopoverProps extends Omit<
  JSX.HTMLAttributes<HTMLDivElement>,
  'popover' | 'ref' | 'children' | 'onKeyDown'
> {
  open: boolean
  onClose: () => void
  /** 横に出す要素。押すと開閉するボタンなら、そのボタンを押して閉じたときにすぐ開き直さない */
  anchor?: Element
  /** anchor を押して閉じたときも、その click を anchor に届ける。anchor が開閉でなく別の操作をするとき */
  passAnchorClick?: boolean
  /** 右クリックした位置など、要素のない場所に出すとき */
  at?: { x: number; y: number }
  side?: Side
  align?: Align
  gap?: number
  /** manual は、ほかのポップオーバーを開いても、Esc や外側のクリックでも閉じない */
  mode?: 'auto' | 'manual'
  /** 親のポップオーバーの中に置いて入れ子にする。入れ子のものは親と同時に開いていられる */
  inline?: boolean
  onOpen?: (el: HTMLDivElement) => void
  onKeyDown?: (e: KeyboardEvent) => void
  ref?: (el: HTMLDivElement) => void
  children: JSX.Element
}

type Target = Pick<PopoverProps, 'anchor' | 'at' | 'side' | 'align' | 'gap'>

export function Popover(props: PopoverProps) {
  const host = useHost()
  const inLayer = useContext(InLayer)
  const rest = omit(
    props,
    'open',
    'onClose',
    'anchor',
    'passAnchorClick',
    'at',
    'side',
    'align',
    'gap',
    'mode',
    'inline',
    'onOpen',
    'onKeyDown',
    'ref',
    'children',
    'class',
  )
  const leaving = useLeaving()
  const open = () => props.open && !leaving()
  let el!: HTMLDivElement
  let target: Target = {}
  let opener: Element | null = null
  let selfClosing = false
  let downOnAnchor = false
  let swallow = false

  const shown = () => el.matches(':popover-open')
  const inAnchor = (t: EventTarget | null) => isNode(t) && !!target.anchor?.contains(t)

  const reposition = () => {
    if (!shown()) return
    const box = target.anchor?.getBoundingClientRect() ?? (target.at && { ...target.at, width: 0, height: 0 })
    if (!box) return
    const win = el.ownerDocument.defaultView ?? window
    // 開くときに縮めて出すので、見た目の大きさでなく本来の大きさで置く
    const size = { width: el.offsetWidth, height: el.offsetHeight }
    const p = place(size, box, { width: win.innerWidth, height: win.innerHeight }, target)
    el.style.left = `${p.left}px`
    el.style.top = `${p.top}px`
    const ox = Math.max(0, Math.min(box.x + box.width / 2 - p.left, size.width))
    const oy = Math.max(0, Math.min(box.y + box.height / 2 - p.top, size.height))
    el.style.transformOrigin = `${ox}px ${oy}px`
  }

  const returnFocus = () => {
    if (!el.contains(el.ownerDocument.activeElement)) return
    if (isHTMLElement(opener) && opener.isConnected) opener.focus({ preventScroll: true })
  }

  const hide = () => {
    if (!shown()) return
    selfClosing = true
    try {
      el.hidePopover()
    } finally {
      selfClosing = false
    }
  }

  // 中のキー操作を、DOM の上で外側にある要素の onKeyDown に渡さない（inline のときは画面の中に置かれる）
  const onKeyDown = (e: KeyboardEvent) => {
    props.onKeyDown?.(e)
    e.stopPropagation()
  }

  const onBeforeToggle = (e: ToggleEvent) => {
    if (e.newState !== 'closed') return
    returnFocus()
    if (selfClosing) return
    swallow = downOnAnchor && !props.passAnchorClick
    props.onClose()
  }

  createEffect(
    () => ({
      open: open(),
      anchor: props.anchor,
      at: props.at,
      side: props.side,
      align: props.align,
      gap: props.gap,
      onOpen: props.onOpen,
    }),
    (s) => {
      target = s
      if (!s.open) return hide()
      if (shown()) return reposition()
      opener = el.ownerDocument.activeElement
      el.style.left = '0px'
      el.style.top = '0px'
      el.showPopover()
      reposition()
      s.onOpen?.(el)
    },
  )

  const follow = () => (target.anchor ? reposition() : props.onClose())
  const onScroll = (e: Event) => {
    if (!(isNode(e.target) && el.contains(e.target))) follow()
  }
  const onBlur = () => props.onClose()

  createEffect(
    () => (open() ? { host: host(), auto: (props.mode ?? 'auto') === 'auto' } : undefined),
    (s) => {
      if (!s) return undefined
      const { win } = s.host
      const sized = new ResizeObserver(reposition)
      sized.observe(el)
      win.addEventListener('scroll', onScroll, { capture: true, passive: true })
      win.addEventListener('resize', follow)
      if (s.auto) win.addEventListener('blur', onBlur)
      return () => {
        sized.disconnect()
        win.removeEventListener('scroll', onScroll, { capture: true })
        win.removeEventListener('resize', follow)
        win.removeEventListener('blur', onBlur)
      }
    },
  )

  // 開いた元のボタンを押すと、押した時点で外側のクリックとして閉じ、続く click で開き直してしまう。その click を捨てる
  const onDown = (e: PointerEvent) => {
    swallow = false
    downOnAnchor = inAnchor(e.target)
  }
  const onClick = (e: MouseEvent) => {
    if (swallow && inAnchor(e.target)) {
      e.stopPropagation()
      e.preventDefault()
    }
    swallow = false
    downOnAnchor = false
  }
  const onKey = () => {
    downOnAnchor = false
  }

  createEffect(host, ({ doc, win }) => {
    doc.addEventListener('pointerdown', onDown, true)
    doc.addEventListener('keydown', onKey, true)
    win.addEventListener('click', onClick, true)
    return () => {
      doc.removeEventListener('pointerdown', onDown, true)
      doc.removeEventListener('keydown', onKey, true)
      win.removeEventListener('click', onClick, true)
    }
  })

  onSettled(() => () => {
    returnFocus()
    hide()
  })

  const node = () => (
    // role は使う側が rest で渡す
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      {...rest}
      ref={(e) => {
        el = e
        if (host().main) coverLayer(e)
        props.ref?.(e)
      }}
      popover={props.mode ?? 'auto'}
      class={[styles.root, props.class]}
      onBeforeToggle={onBeforeToggle}
      onKeyDown={onKeyDown}
    >
      {props.children}
    </div>
  )

  return <>{(props.inline ?? inLayer) ? node() : <Portal mount={host().doc.body}>{node()}</Portal>}</>
}
