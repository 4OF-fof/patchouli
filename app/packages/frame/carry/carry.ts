import { createSignal } from 'solid-js'
import { isHTMLElement, requestFrame, startDrag } from '@patchouli/ui'
import { msOf } from '@patchouli/motion'
import styles from './carry.module.css'

/** 写しの長い辺をこの長さ（px）まで縮める。 */
const FACE = 96
/** 写しをカーソルの右下にずらす量（px）。落とす先の文字を隠さないため。 */
const OFFSET = 12
/** 落とす先の上でこの距離（px）より動かさなければ、止めているとみなす。 */
const REST = 6

/** 運んだものを落とす先。 */
export interface DropTarget {
  /** 運んでいるものを受けるか。受けないものの上では印を出さず、離しても何もしない */
  accepts: (data: unknown) => boolean
  drop: (data: unknown) => void
  /** 上で `--delay-carry-open` のあいだ待ったとき。開いて中へも落とせるようにする */
  hold?: (data: unknown) => void
}

export interface CarryOptions {
  /** 運ぶもの。落とす先の accepts・drop・hold に渡す */
  data: unknown
  /** カーソルに付ける写しの元 */
  face: Element
  /** 運ぶ数。2 以上なら写しの後ろに紙を重ねて数を添える */
  count: number
  /** 動かし始めたとき */
  onStart?: () => void
}

const targets = new WeakMap<Element, () => DropTarget | undefined>()
const [over, setOver] = createSignal<Element>()

/** 落とす先にする。ref で要素を受け取り、上に運んでいるあいだ over が true になる。target が undefined を返すあいだは受けない */
export function useDropTarget(target: () => DropTarget | undefined) {
  let el: Element | undefined
  return {
    ref: (e: Element) => {
      el = e
      targets.set(e, target)
    },
    over: () => {
      const o = over()
      return !!o && o === el
    },
  }
}

function ghostOf(face: Element, count: number) {
  const doc = face.ownerDocument
  const clone = face.cloneNode(true)
  if (!isHTMLElement(clone)) return undefined
  for (const m of clone.querySelectorAll('video, audio, iframe')) m.remove()
  const r = face.getBoundingClientRect()
  const k = Math.min(1, FACE / Math.max(r.width, r.height, 1))
  // 縮めても中の文字を折り返し直さないよう、元の大きさのまま scale で縮める
  Object.assign(clone.style, {
    width: `${r.width}px`,
    height: `${r.height}px`,
    scale: String(k),
    transformOrigin: '0 0',
  })
  const g = doc.createElement('div')
  g.className = styles.ghost
  g.inert = true
  g.setAttribute('aria-hidden', 'true')
  g.style.setProperty('--carry-w', `${r.width * k}px`)
  g.style.setProperty('--carry-h', `${r.height * k}px`)
  const stack = doc.createElement('div')
  stack.className = styles.stack
  if (count > 1) stack.dataset.more = count > 2 ? '2' : '1'
  const box = doc.createElement('div')
  box.className = styles.face
  box.append(clone)
  stack.append(box)
  g.append(stack)
  if (count > 1) {
    const n = doc.createElement('span')
    n.className = styles.count
    n.textContent = String(count)
    g.append(n)
  }
  // 窓のほかの重なりより前に出すため top layer に出す
  g.popover = 'manual'
  doc.body.append(g)
  g.showPopover()
  return {
    move: (x: number, y: number) => {
      g.style.transform = `translate(${x + OFFSET}px, ${y + OFFSET}px)`
    },
    remove: () => g.remove(),
  }
}

/**
 * 押した所から運ぶ。pointerdown から呼ぶ。動かすまではふつうの押下のままにし、動かしたら写しをカーソルに付ける。
 * 受ける落とす先の上で離したら drop に渡し、Esc でやめる。落とす先の上で待つと hold を呼び、開いた画面の落とす先もそのまま拾う
 */
export function startCarry(e: PointerEvent, o: CarryOptions) {
  const doc = o.face.ownerDocument
  let ghost: ReturnType<typeof ghostOf>
  let cur: { el: Element; t: DropTarget } | undefined
  let at = { x: e.clientX, y: e.clientY }
  let wait: ReturnType<typeof setTimeout> | undefined
  /** 待ち始めた位置。開くまでは、ここから REST より離れたら数え直す */
  let rest: { x: number; y: number } | undefined
  let frame: (() => void) | undefined

  const targetAt = (x: number, y: number) => {
    for (let n = doc.elementFromPoint(x, y); n; n = n.parentElement) {
      const get = targets.get(n)
      if (!get) continue
      const t = get()
      return t?.accepts(o.data) ? { el: n, t } : undefined
    }
    return undefined
  }
  // 落とす先の上を通り過ぎただけで開かないよう、止めているあいだだけ数える
  const arm = (next: typeof cur) => {
    clearTimeout(wait)
    rest = undefined
    const hold = next?.t.hold
    if (!next || !hold) return
    rest = at
    wait = setTimeout(
      () => {
        if (cur?.el !== next.el) return
        rest = undefined
        hold(o.data)
        // 開いた画面の落とす先を、カーソルを動かさなくても拾う
        frame = requestFrame(doc, () => point(at.x, at.y))
      },
      msOf(doc.documentElement, '--delay-carry-open'),
    )
  }
  const point = (x: number, y: number) => {
    at = { x, y }
    const next = targetAt(x, y)
    if (next?.el === cur?.el) {
      cur = next
      if (rest && Math.hypot(x - rest.x, y - rest.y) > REST) arm(next)
      return
    }
    cur = next
    setOver(next?.el)
    arm(next)
  }
  const stop = () => {
    clearTimeout(wait)
    frame?.()
    ghost?.remove()
    ghost = undefined
    setOver(undefined)
  }

  startDrag(e, {
    perFrame: true,
    escape: true,
    start: (m) => {
      o.onStart?.()
      ghost = ghostOf(o.face, o.count)
      ghost?.move(m.clientX, m.clientY)
    },
    move: (m) => {
      ghost?.move(m.clientX, m.clientY)
      point(m.clientX, m.clientY)
    },
    end: (up) => {
      const to = up && cur
      cur = undefined
      stop()
      to?.t.drop(o.data)
    },
  })
}
