import { For, createEffect, createMemo, createSignal, onCleanup, onSettled } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { onReflow } from '../../ui/reflow'
import { ms } from '../../ui/tokens'
import styles from './JustifiedList.module.css'

export interface JustifiedListProps<T> {
  /** スクロールする枠。見えている段を決めるのに使う */
  scroll: () => HTMLElement | undefined
  items: readonly T[]
  /** カードの縦横比。カードが --ar に渡す値と同じにする */
  ratio: (it: T) => number
  /** 段の高さの目安 */
  height: number
  gap?: number
  /** 項目を見分ける値。渡すと、項目が加わったときや縦横比が変わったときに、カードを前の位置から動かす */
  key?: (it: T) => string
  /** 一覧の外から新しく加わった項目か。前の一覧になかった項目がすべてこれに当たるときだけ動かす */
  fresh?: (it: T) => boolean
  children: (it: T) => JSX.Element
}

interface Row<T> {
  items: T[]
  /** サムネイルの高さ。名前などの分は描いてから測る */
  h: number
  /** 最後の段で、幅いっぱいまで伸ばさないもの。上の段と同じ高さで左に寄せる */
  last: boolean
}

/** 見えている所の上下に、この画面数分だけ描いておく */
const AHEAD = 1

const ID = 'justified'

interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** 前の項目がすべて同じ順のまま残り、新しい項目が加わったか中身が変わったか。絞り込みや並び順を変えたときは動かさない */
function grows<T>(old: readonly T[], next: readonly T[], key: (it: T) => string, fresh?: (it: T) => boolean) {
  if (old.length === next.length && old.every((x, i) => x === next[i])) return false
  const at = new Map(next.map((it, i) => [key(it), i]))
  const had = new Set<string>()
  let last = -1
  for (const it of old) {
    const k = key(it)
    const i = at.get(k)
    if (i === undefined || i < last) return false
    last = i
    had.add(k)
  }
  return !fresh || next.every((it) => had.has(key(it)) || fresh(it))
}

const calm = (el: Element) => !!el.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * 縦横比を保ったまま段の幅いっぱいに並べ、見えている所の近くの段だけを描く。
 * 段の分け方は flex-wrap と同じ規則で求め、段の中の幅は CSS の flex に任せる。
 * 描いていない段の高さは、サムネイルの高さに、描いた段で測った名前などの高さを足して見積もる。
 */
export function JustifiedList<T>(props: JustifiedListProps<T>) {
  let root!: HTMLDivElement
  const gap = () => props.gap ?? 8
  const [width, setWidth] = createSignal(0)
  const [view, setView] = createSignal({ top: 0, bottom: 0 })
  let seen: readonly T[] | undefined
  let before: Map<string, Box> | undefined

  const rows = createMemo((prev: Row<T>[] = []) => {
    const w = width()
    if (!w) return []
    // 並べ直す前の DOM が残っているうちに、カードの位置を覚える
    if (props.items !== seen) {
      if (seen && props.key && elRows.size && !calm(root) && grows(seen, props.items, props.key, props.fresh))
        before ??= positions()
      seen = props.items
    }
    const hh = props.height
    const g = gap()
    const reuse = new Map(prev.map((r) => [r.items[0], r]))
    const out: Row<T>[] = []
    let line: T[] = []
    let basis = 0
    let ars = 0
    const flush = (end: boolean) => {
      const n = line.length
      // 最後の段は上の段と同じ高さにする。その高さで幅に収まらなければ、ほかの段と同じく幅いっぱいに広げる
      const top = out.at(-1)?.h ?? hh
      const last = end && ars * top + g * (n - 1) < w
      const h = last ? top : (w - g * (n - 1)) / ars
      const old = reuse.get(line[0])
      const same =
        old && old.last === last && old.h === h && old.items.length === n && old.items.every((x, i) => x === line[i])
      out.push(same ? old : { items: line, h, last })
      line = []
      basis = 0
      ars = 0
    }
    for (const it of props.items) {
      const ar = props.ratio(it)
      if (line.length && basis + ar * hh + g * line.length > w) flush(false)
      line.push(it)
      basis += ar * hh
      ars += ar
    }
    if (line.length) flush(true)
    return out
  })

  // 測った段の高さ。段は作り直すと別のものになるので、古いものは勝手に消える
  const sizes = new WeakMap<Row<T>, number>()
  const [measured, setMeasured] = createSignal(0)
  const [extra, setExtra] = createSignal(0)
  const heightOf = (r: Row<T>) => sizes.get(r) ?? r.h + extra()
  const offsets = createMemo(() => {
    void measured()
    const out = [0]
    for (const r of rows()) out.push((out.at(-1) ?? 0) + heightOf(r) + gap())
    return out
  })
  const total = () => Math.max(0, (offsets().at(-1) ?? 0) - gap())

  const range = createMemo(
    () => {
      const o = offsets()
      const { top, bottom } = view()
      let a = 0
      while (a < rows().length && (o[a + 1] ?? 0) <= top) a++
      let b = a
      while (b < rows().length && (o[b] ?? 0) < bottom) b++
      return [a, b] as const
    },
    { equals: (x, y) => x[0] === y[0] && x[1] === y[1] },
  )
  const shown = createMemo(() => rows().slice(range()[0], range()[1]))

  // ResizeObserver の中で大きさを変えると、そのフレームで測り切れずにエラーになるので、描き直しは次のフレームに回す
  let remeasure = 0
  let resized = 0
  let nextExtra = 0
  const elRows = new Map<Element, Row<T>>()
  const ro = new ResizeObserver((entries) => {
    for (const e of entries) {
      const r = elRows.get(e.target)
      if (!r) continue
      const h = e.borderBoxSize[0]?.blockSize ?? e.target.getBoundingClientRect().height
      if (sizes.get(r) === h) continue
      sizes.set(r, h)
      nextExtra = Math.max(0, h - r.h)
      remeasure ||= requestAnimationFrame(() => {
        remeasure = 0
        setExtra(nextExtra)
        setMeasured((n) => n + 1)
      })
    }
  })
  const watch = (r: Row<T>) => {
    let el: HTMLDivElement | undefined
    onCleanup(() => {
      if (!el) return
      ro.unobserve(el)
      elRows.delete(el)
    })
    return (e: HTMLDivElement) => {
      el = e
      elRows.set(e, r)
      ro.observe(e)
    }
  }

  /** 描いている段のカード。段の子は項目と同じ順に並ぶ */
  const cards = () => {
    const key = props.key
    const out: (readonly [string, HTMLElement])[] = []
    if (!key) return out
    for (const [el, r] of elRows)
      r.items.forEach((it, i) => {
        const c = el.children[i]
        if (c instanceof HTMLElement) out.push([key(it), c])
      })
    return out
  }
  /** カードのいまの位置。動いている途中なら、その途中の位置を覚えて動きを止める */
  const positions = () => {
    const at = root.getBoundingClientRect()
    const out = new Map<string, Box>()
    for (const [k, el] of cards()) {
      const r = el.getBoundingClientRect()
      out.set(k, { x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height })
      for (const a of el.getAnimations()) if (a.id === ID) a.cancel()
    }
    return out
  }
  // 並べ直したあと、カードを覚えた位置から動かす。新しく加わったカードはフェードして出す
  createEffect(
    () => rows(),
    () => {
      const from = before
      before = undefined
      if (!from || !root.isConnected) return
      const css = getComputedStyle(root)
      const timing = {
        duration: ms(css.getPropertyValue('--dur')),
        easing: css.getPropertyValue('--ease').trim() || 'ease',
        id: ID,
      }
      const at = root.getBoundingClientRect()
      for (const [k, el] of cards()) {
        const r = el.getBoundingClientRect()
        if (!r.width || !r.height) continue
        const b = from.get(k)
        if (!b) {
          el.animate(
            [
              { opacity: 0, transform: 'scale(0.9)' },
              { opacity: 1, transform: 'none' },
            ],
            timing,
          )
          continue
        }
        const x = b.x - (r.left - at.left)
        const y = b.y - (r.top - at.top)
        if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && Math.abs(b.w - r.width) < 0.5 && Math.abs(b.h - r.height) < 0.5)
          continue
        el.animate(
          [
            {
              transformOrigin: '0 0',
              transform: `translate(${x}px, ${y}px) scale(${b.w / r.width}, ${b.h / r.height})`,
            },
            { transformOrigin: '0 0', transform: 'none' },
          ],
          timing,
        )
      }
    },
  )

  // 幅が変わって並べ直すときは、見えている所の先頭の段の最初の項目を同じ位置に保つ。
  // 項目は幅が変わる前に覚えておく。幅が変わるときには、上にある一覧がすでに並び直していることがあるため。
  // スクロールしていなければ、最初に覚えた項目を使い続ける。
  // 並べ直すたびに段の先頭の項目で覚え直すと、列の開け閉めをくり返すうちに前へずれていく
  let anchor: { item: T; d: number; top: number; items: readonly T[] } | undefined
  let keep = false
  const visibleTop = (s: HTMLElement) => s.getBoundingClientRect().top - root.getBoundingClientRect().top
  const anchorAt = (s: HTMLElement) => {
    const vt = visibleTop(s)
    if (vt <= 0) return undefined
    const o = offsets()
    const rs = rows()
    let a = 0
    while (a < rs.length && (o[a + 1] ?? 0) <= vt) a++
    const it = rs[a]?.items[0]
    return it === undefined ? undefined : { item: it, d: (o[a] ?? 0) - vt, top: s.scrollTop, items: props.items }
  }
  createEffect(
    () => offsets(),
    (o) => {
      if (!keep) return
      keep = false
      const s = props.scroll()
      const k = anchor
      if (!s || !k || !root.isConnected) return
      const i = rows().findIndex((r) => r.items.includes(k.item))
      if (i < 0) return
      s.scrollTop += (o[i] ?? 0) - k.d - visibleTop(s)
      k.top = s.scrollTop
    },
  )

  const update = () => {
    const s = props.scroll()
    if (!s) return
    const w = root.clientWidth
    if (w !== width() && rows().length) keep = !!anchor
    else if (!anchor || anchor.top !== s.scrollTop || anchor.items !== props.items) anchor = anchorAt(s)
    setWidth(w)
    const top = visibleTop(s)
    const h = s.clientHeight
    setView({ top: top - h * AHEAD, bottom: top + h * (1 + AHEAD) })
  }
  onSettled(() => {
    // 列の開け閉めで幅を止めたときは、止めた幅ですぐに並べ直す
    onReflow(root, update)
    update()
    const s = props.scroll()
    if (!s) return undefined
    // 上にあるものの大きさが変わると、スクロールしなくても位置がずれるので、中身の大きさの変化でも確かめる
    const size = new ResizeObserver(() => {
      resized ||= requestAnimationFrame(() => {
        resized = 0
        update()
      })
    })
    size.observe(root)
    size.observe(s)
    if (s.firstElementChild) size.observe(s.firstElementChild)
    s.addEventListener('scroll', update, { passive: true })
    return () => {
      size.disconnect()
      s.removeEventListener('scroll', update)
    }
  })
  onCleanup(() => {
    ro.disconnect()
    cancelAnimationFrame(remeasure)
    cancelAnimationFrame(resized)
  })

  return (
    <div
      ref={root}
      class={styles.root}
      data-reflow
      style={{
        height: `${total()}px`,
        '--hh': `${props.height}px`,
        '--gap': `${gap()}px`,
      }}
    >
      <div class={styles.rows} style={{ top: `${offsets()[range()[0]] ?? 0}px` }}>
        <For each={shown()}>
          {(r) => (
            <div
              ref={watch(r)}
              class={styles.row}
              data-last={r.last || undefined}
              style={r.last ? { '--row-h': `${r.h}px` } : undefined}
            >
              <For each={r.items}>{(it) => props.children(it)}</For>
            </div>
          )}
        </For>
      </div>
    </div>
  )
}
