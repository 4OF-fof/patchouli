import { createEffect, createSignal, getOwner, onCleanup, onSettled, runWithOwner } from 'solid-js'
import type { Mounted } from '../../../plugins/sdk'
import { onFailureIn } from '../../plugins/shared'
import { type UiModule, holdStyle, loadUi, scriptFailed, scriptVersion } from '../../plugins/ui'
import { usePlaced } from './placed'

/** スクリプトの描く関数を、描く要素に当てたもの。false を返すと描かなかったことにする。 */
export type ScriptDraw = (el: HTMLElement) => Mounted | Promise<Mounted>

/** API を、描く所のもの（音・見えているか）に差し替え、リスナーを描いたものを片付けるときに解除するようにする。 */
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
  const { place, release: releaseSubs } = usePlaced()
  let closed = false
  /** 読み込んだスクリプトの版。失敗をそのプラグインに知らせるのに使う */
  let url: string | undefined
  let off: (() => void) | undefined
  let release: (() => void) | undefined
  let stop: (() => void) | undefined
  /** 描き始めた回数。描き直したら、前の読み込みの続きは捨てる */
  let run = 0
  const [shown, setShown] = createSignal<{ url: string; version: string }>()

  const close = () => {
    const f = off
    off = undefined
    try {
      f?.()
    } catch (e) {
      console.warn('プラグインの表示を閉じられない', e)
    }
    releaseSubs()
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
    releaseSubs()
    o.el().replaceChildren()
    o.onDecline?.()
  }
  const draw = async (d: ScriptDraw, gone = () => closed) => {
    const r = await runWithOwner(owner, () => d(o.el()))
    if (r === false) decline()
    else if (gone()) r?.()
    else off = r ?? undefined
  }
  const start = async () => {
    const mine = ++run
    const gone = () => closed || mine !== run
    const s = await o.source()
    if (gone()) return
    if (!s) return decline()
    const version = scriptVersion(s.url)
    const mod = await loadUi(s.url)
    if (gone()) return
    url = version
    setShown({ url: s.url, version })
    const d = o.pick(mod, s, place)
    if (!d) return decline()
    release = holdStyle(s.url)
    await draw(d, gone)
  }

  onSettled(() => {
    stop = onFailureIn(o.el(), fail)
    start()
      .catch(fail)
      .finally(() => closed || o.onSettle?.())
  })
  // プラグインを読み直してスクリプトが書き換わっていたら、新しい版で描き直す
  createEffect(
    () => {
      const s = shown()
      return !!s && s.version !== scriptVersion(s.url)
    },
    (moved) => {
      if (!moved || closed) return
      close()
      release?.()
      release = undefined
      o.el().replaceChildren()
      start().catch(fail)
    },
  )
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
