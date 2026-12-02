import { getOwner, onCleanup, onSettled, runWithOwner } from 'solid-js'
import type { Mounted } from '../../../plugins/sdk'
import { onFailureIn } from '../../plugins/shared'
import { type UiModule, holdStyle, loadUi, scriptFailed } from '../../plugins/ui'
import { usePlaced } from './placed'

/** スクリプトの描く関数を、描く要素に当てたもの。false を返すと描かなかったことにする。 */
export type ScriptDraw = (el: HTMLElement) => Mounted | Promise<Mounted>

/** API を、描く所のもの（音・見えているか）に差し替える。 */
export type Place = <A extends object>(api: A) => A

export interface ScriptOptions<S extends { url: string }> {
  /** 描く要素。描き始めるときに読む */
  el: () => HTMLElement
  /** 読み込むスクリプト。描かないときは undefined */
  source: () => S | undefined | Promise<S | undefined>
  /** 読み込んだモジュールから描く関数を選ぶ。描く関数がなければ undefined を返す。投げた例外はスクリプトの失敗として知らせる */
  pick: (mod: UiModule, source: S, place: Place) => ScriptDraw | undefined
  /** 描かないか、描く関数がないか、描く関数が false を返したとき */
  onDecline?: () => void
  /** 読み込みか描くのに失敗したときと、描いたものが動いている途中で失敗したとき。描いたものは片付けてある */
  onError?: (e: unknown) => void
  /** 描き終えたか、描けなかったとき */
  onSettle?: () => void
}

/**
 * スクリプトに描かせる。描く関数はこの部品の owner の中で呼ぶので、スクリプトの render は窓・見えているか・音の文脈を引き継ぐ。
 * スクリプトの CSS は描いているあいだ保ち、部品がなくなったら描いたものを片付ける。
 */
export function useScript<S extends { url: string }>(o: ScriptOptions<S>) {
  const owner = getOwner()
  const place = usePlaced()
  let closed = false
  let url: string | undefined
  let off: (() => void) | undefined
  let release: (() => void) | undefined
  let stop: (() => void) | undefined

  const close = () => {
    const f = off
    off = undefined
    try {
      f?.()
    } catch (e) {
      console.warn('プラグインの表示を閉じられない', e)
    }
  }
  // 読み込みの失敗は loadUi が知らせる
  const fail = (e: unknown) => {
    if (closed) return
    if (url) scriptFailed(url, e)
    close()
    o.el().replaceChildren()
    o.onError?.(e)
  }
  const decline = () => {
    if (closed) return
    o.el().replaceChildren()
    o.onDecline?.()
  }
  const draw = async (d: ScriptDraw) => {
    const r = await runWithOwner(owner, () => d(o.el()))
    if (r === false) decline()
    else if (closed) r?.()
    else off = r ?? undefined
  }
  const start = async () => {
    const s = await o.source()
    if (closed) return
    if (!s) return decline()
    const mod = await loadUi(s.url)
    if (closed) return
    url = s.url
    const d = o.pick(mod, s, place)
    if (!d) return decline()
    release = holdStyle(s.url)
    await draw(d)
  }

  onSettled(() => {
    stop = onFailureIn(o.el(), fail)
    start()
      .catch(fail)
      .finally(() => closed || o.onSettle?.())
  })
  onCleanup(() => {
    closed = true
    stop?.()
    close()
    release?.()
  })

  return {
    place,
    /** 描いたものを片付けてから、d で描き直す */
    redraw: (d: ScriptDraw) => {
      close()
      o.el().replaceChildren()
      draw(d).catch(fail)
    },
    /** 描いたものに対して f を呼ぶ。失敗したら描いたものを片付ける */
    run: (f: (el: HTMLElement) => void) => {
      try {
        runWithOwner(owner, () => f(o.el()))
      } catch (e) {
        fail(e)
      }
    },
  }
}
