import { Show, createContext, createSignal, onCleanup, onSettled, useContext } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { type Selection, createSelection } from '../../app/selection'
import { useActions } from '../../shell/actions'
import { useItemMenu } from '../Thumb/Thumb'
import { useTabActive } from '../../shell/tabs/TabPane'
import styles from './Selection.module.css'

const Global = createContext<Selection | null>(null)

/** アプリ全体で 1 つの選択を配る。なければ、選べる範囲ごとに持つ。 */
export const SelectionProvider = Global
export const useSelection = () => useContext(Global)

interface Area {
  sel: Selection
  /** カードを押したとき。選んでいなければ open を呼ぶ。 */
  click: (e: MouseEvent, id: string, open: () => void) => void
}

const AreaContext = createContext<Area | null>(null)

/** 中のカード（Tile）が、選べるかどうかと押したときの動きを知るのに使う。 */
export const useSelectArea = () => useContext(AreaContext)

export interface SelectAreaProps {
  /** 中の項目の並び。Shift で範囲を選ぶときと、Ctrl A に使う。 */
  order: () => string[]
  class?: string
  ref?: (el: HTMLDivElement) => void
  children: JSX.Element
}

type Rect = { x0: number; y0: number; x1: number; y1: number }

const MOVED = 4
const SKIP = 'button, a, input, textarea, select, label, [role="tab"], [contenteditable="true"]'

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || !!t.closest('input, textarea, select'))

/**
 * カードを選べる範囲。Ctrl か Shift を押しているあいだはホバーしているカードに、選んでいるものがあればすべてのカードに選ぶ印を出す。
 * 空いた所からのドラッグで囲んで選ぶ。
 * 空いた所を押すか Esc で選択を外し、Ctrl A ですべて選ぶ。← → で前後のカードに移り、F2 で名前を変更し、Delete で選んだ項目を削除する。
 * カードは data-card を付けた要素で、並んだ順に移る。
 */
export function SelectArea(props: SelectAreaProps) {
  const sel = useSelection() ?? createSelection()
  const [mod, setMod] = createSignal(false)
  const [rect, setRect] = createSignal<Rect>()
  let el!: HTMLDivElement
  let base: string[] = []
  let dragged = false

  const click = (e: MouseEvent, id: string, open: () => void) => {
    if (e.shiftKey) sel.extend(id, props.order())
    else if (e.ctrlKey || e.metaKey || sel.ids().length) sel.toggle(id)
    else open()
  }

  const active = useTabActive()
  const onKey = (e: KeyboardEvent) => {
    if (!active()) return
    setMod(e.ctrlKey || e.metaKey || e.shiftKey)
    if (e.type !== 'keydown' || e.defaultPrevented || typing(e.target)) return
    if (e.key === 'Escape' && sel.ids().length) {
      e.preventDefault()
      sel.clear()
    }
  }
  // 帯のボタンなど、カードの外にフォーカスがあるときは矢印で移らない
  const canStep = () => {
    const now = el.ownerDocument.activeElement
    return !now || now === el.ownerDocument.body || el.contains(now)
  }
  const itemMenu = useItemMenu()
  // フォーカスしたカード、なければ 1 つだけ選んでいる項目
  const target = () => {
    const now = el.ownerDocument.activeElement
    const card = now instanceof HTMLElement && el.contains(now) ? now.closest<HTMLElement>('[data-select]') : null
    return card?.dataset.select ?? (sel.ids().length === 1 ? sel.ids()[0] : undefined)
  }
  const step = (d: -1 | 1) => {
    const cards = [...el.querySelectorAll<HTMLElement>('[data-card]')]
    const now = cards.findIndex((c) => c === el.ownerDocument.activeElement)
    const next = cards[now < 0 ? (d > 0 ? 0 : cards.length - 1) : Math.min(Math.max(now + d, 0), cards.length - 1)]
    next?.focus({ preventScroll: true })
    next?.scrollIntoView({ block: 'nearest' })
  }
  useActions(() => [
    { id: 'select-all', label: 'すべて選択', keys: 'Ctrl A', run: () => sel.set(props.order()) },
    { id: 'prev-card', label: '前の項目へ移動', keys: '←', keyOnly: true, enabled: canStep, run: () => step(-1) },
    { id: 'next-card', label: '次の項目へ移動', keys: '→', keyOnly: true, enabled: canStep, run: () => step(1) },
    {
      id: 'rename-card',
      label: '項目の名前を変更',
      keys: 'F2',
      keyOnly: true,
      enabled: () => !!itemMenu && !!target(),
      run: () => {
        const id = target()
        if (id) itemMenu?.open(id, { x: 0, y: 0, rename: true })
      },
    },
    {
      id: 'delete-selected',
      label: '選択中の項目を削除',
      keys: 'Delete',
      keyOnly: true,
      enabled: () => !!sel.ids().length && !!sel.onDelete,
      run: () => sel.onDelete?.(sel.ids()),
    },
  ])
  const offMod = () => setMod(false)
  onSettled(() => {
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    window.addEventListener('blur', offMod)
  })
  onCleanup(() => {
    window.removeEventListener('keydown', onKey)
    window.removeEventListener('keyup', onKey)
    window.removeEventListener('blur', offMod)
  })

  // 囲んでいるあいだは、カードの位置を囲み始めに 1 度だけ測り、カーソルの動きは 1 フレームに 1 回まとめて見る。
  // 位置はスクロールしても合うよう、範囲の中の位置で控える
  let boxes: { id: string; l: number; t: number; r: number; b: number }[] = []
  let hit = ''
  let at: { x: number; y: number } | undefined
  let frame = 0
  const origin = () => {
    const r = el.getBoundingClientRect()
    return { x: r.left - el.scrollLeft, y: r.top - el.scrollTop }
  }
  const measure = () => {
    const o = origin()
    boxes = [...el.querySelectorAll<HTMLElement>('[data-select]')].flatMap((c) => {
      const b = c.getBoundingClientRect()
      const id = c.dataset.select
      return id ? [{ id, l: b.left - o.x, t: b.top - o.y, r: b.right - o.x, b: b.bottom - o.y }] : []
    })
  }
  const update = () => {
    frame = 0
    const r = rect()
    if (!r || !at) return
    const next = { ...r, x1: at.x, y1: at.y }
    setRect(next)
    if (!dragged && Math.abs(next.x1 - next.x0) + Math.abs(next.y1 - next.y0) <= MOVED) return
    if (!dragged) measure()
    dragged = true
    const o = origin()
    const [l, rr] = [Math.min(next.x0, next.x1) - o.x, Math.max(next.x0, next.x1) - o.x]
    const [t, b] = [Math.min(next.y0, next.y1) - o.y, Math.max(next.y0, next.y1) - o.y]
    const ids = boxes.filter((c) => c.l < rr && c.r > l && c.t < b && c.b > t).map((c) => c.id)
    const key = ids.join('\n')
    if (key === hit) return
    hit = key
    sel.set([...new Set([...base, ...ids])])
  }
  const onDown = (e: PointerEvent) => {
    dragged = false
    if (e.button !== 0 || !(e.target instanceof Element) || e.target.closest(`${SKIP}, [data-select]`)) return
    base = e.ctrlKey || e.metaKey || e.shiftKey ? sel.ids() : []
    hit = ''
    setRect({ x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY })
    el.setPointerCapture(e.pointerId)
  }
  const onMove = (e: PointerEvent) => {
    if (!rect()) return
    at = { x: e.clientX, y: e.clientY }
    frame ||= requestAnimationFrame(update)
  }
  // 離す前の最後の動きを、続く click の前に反映する
  const onUp = () => {
    if (frame) {
      cancelAnimationFrame(frame)
      update()
    }
    setRect(undefined)
    boxes = []
    at = undefined
  }
  onCleanup(() => cancelAnimationFrame(frame))
  const onClick = (e: MouseEvent) => {
    if (dragged || !(e.target instanceof Element) || e.target.closest(`${SKIP}, [data-select]`)) return
    if (!(e.ctrlKey || e.metaKey || e.shiftKey)) sel.clear()
  }
  const box = () => {
    const r = rect()
    if (!r || !dragged) return undefined
    return {
      left: `${Math.min(r.x0, r.x1)}px`,
      top: `${Math.min(r.y0, r.y1)}px`,
      width: `${Math.abs(r.x1 - r.x0)}px`,
      height: `${Math.abs(r.y1 - r.y0)}px`,
    }
  }

  return (
    <AreaContext value={{ sel, click }}>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- 空いた所を押して選択を外す。キーボードでは Esc で外す */}
      <div
        ref={(e) => {
          el = e
          props.ref?.(e)
        }}
        class={`${styles.root} ${props.class ?? ''}`}
        data-mod={mod() || undefined}
        data-any={sel.ids().length > 0 || undefined}
        data-dragging={!!rect() || undefined}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onClick={onClick}
      >
        {props.children}
        <Show when={box()}>{(s) => <div class={styles.rect} style={s()} />}</Show>
      </div>
    </AreaContext>
  )
}
