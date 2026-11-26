/**
 * 列の開け閉めで横の幅が変わるあいだの一覧の動き。毎フレーム並べ直すと、段の分かれ目で要素が飛んでがたつく。
 * そこで一覧は開け閉めのあとの幅で 1 回だけ並べ直し、要素は前の位置から新しい位置へ動かす。
 * 一覧の枠に data-reflow を付ける。要素は data-select の値で前後を対応させ、なければ枠の直下の要素どうしを対応させる。
 * 幅を JS で決める一覧は、onReflow で止めた幅を受け取る。
 */

type Lock = (width: number | undefined) => void

const locks = new WeakMap<Element, Lock>()

/** 一覧の幅を止めたとき（width）と、戻したとき（undefined）に呼ぶ関数を登録する。 */
export function onReflow(root: Element, lock: Lock) {
  locks.set(root, lock)
}

const ID = 'reflow'

const itemsOf = (root: HTMLElement): (readonly [unknown, HTMLElement])[] => {
  const keyed = [...root.querySelectorAll<HTMLElement>('[data-select]')]
  if (keyed.length) return keyed.map((el) => [el.dataset.select, el] as const)
  return [...root.children].flatMap((el) => (el instanceof HTMLElement ? [[el, el] as const] : []))
}

export interface Timing {
  duration: number
  easing: string
}

export interface Reflow {
  /** 開け閉めのあとの姿にしたところで呼ぶ。一覧の幅を測る */
  measure(): void
  /** 一覧を測った幅で止めて並べ直し、要素を前の位置から動かす。clock と同じ時刻から動かす */
  play(timing: Timing, clock: Animation): void
  /** 止めた幅を戻す */
  end(): void
}

/** scope の中の見えている一覧について、要素のいまの位置を覚える。前の動きが残っていれば、その途中の位置から動かす。 */
export function reflow(scope: Element[]): Reflow {
  const lists = scope
    .flatMap((s) =>
      [...(s.matches('[data-reflow]') ? [s] : []), ...s.querySelectorAll('[data-reflow]')].map((root) => ({ s, root })),
    )
    .filter(
      (x): x is { s: Element; root: HTMLElement } =>
        x.root instanceof HTMLElement && x.root.checkVisibility({ visibilityProperty: true }),
    )
    .map(({ s, root }) => {
      const at = s.getBoundingClientRect()
      const items = itemsOf(root)
      // 位置は横の page からの位置で覚える。page は列に押されて動くので、その分は page と一緒に動かす。
      // 上の一覧が並び直して高さが変わり、押し下げられた分は、要素を動かして詰める
      const before = new Map(
        items.map(([k, el]) => {
          const r = el.getBoundingClientRect()
          return [k, { x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height }] as const
        }),
      )
      for (const [, el] of items) for (const a of el.getAnimations()) if (a.id === ID) a.cancel()
      return { s, root, before, width: 0, saved: '', locked: false }
    })
  let frame = 0
  return {
    measure() {
      for (const l of lists) l.width = l.root.offsetWidth
    },
    play(timing, clock) {
      for (const l of lists) {
        l.locked = true
        l.saved = l.root.style.width
        l.root.style.width = `${l.width}px`
        locks.get(l.root)?.(l.width)
      }
      // JS で幅を決める一覧が描き直してから、描く前のフレームで測る
      frame = requestAnimationFrame(() => {
        frame = 0
        for (const l of lists) {
          const at = l.s.getBoundingClientRect()
          for (const [k, el] of itemsOf(l.root)) {
            const r = el.getBoundingClientRect()
            if (!r.width || !r.height) continue
            const b = l.before.get(k)
            let frames: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }]
            if (b) {
              const x = b.x - (r.left - at.left)
              const y = b.y - (r.top - at.top)
              if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && Math.abs(b.w - r.width) < 0.5) continue
              const move = `translate(${x}px, ${y}px) scale(${b.w / r.width}, ${b.h / r.height})`
              frames = [
                { transformOrigin: '0 0', transform: move },
                { transformOrigin: '0 0', transform: 'none' },
              ]
            }
            const a = el.animate(frames, { ...timing, id: ID })
            a.currentTime = clock.currentTime
          }
        }
      })
    },
    end() {
      cancelAnimationFrame(frame)
      for (const l of lists) {
        if (!l.locked) continue
        l.locked = false
        l.root.style.width = l.saved
        locks.get(l.root)?.(undefined)
      }
    },
  }
}
