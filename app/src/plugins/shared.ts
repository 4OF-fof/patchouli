/*
 * プラグインのスクリプトへ渡すモジュールの表。名前の一覧は SDK の shared.ts にある。
 * スクリプトの import は build で globalThis[Symbol.for(SHARED_KEY)][名前] への参照に書き換わるので、スクリプトを読み込む前に表を置く。
 */
import * as solid from 'solid-js'
import * as web from '@solidjs/web'
import {
  type ClientErrorHook,
  ContextNotFoundError,
  NoOwnerError,
  NotReadyError,
  ROOT_ERROR_HOOK,
} from '@solidjs/signals'
import * as motion from '@patchouli/motion'
import * as ui from '@patchouli/ui'
import { SHARED_KEY, type SharedName } from '../../plugins/sdk/shared'
import { message } from '../model/busy'

// Solid のリリース版はこれらを文のない例外で投げ、クラスの名前も縮められるので、クラスで見分けて名前を添える
const SOLID_ERRORS = [
  [ContextNotFoundError, 'ContextNotFoundError'],
  [NoOwnerError, 'NoOwnerError'],
  [NotReadyError, 'NotReadyError'],
] as const

/** スクリプトの失敗の文。文のない例外は、例外の名前にする。 */
export const failureText = (e: unknown) => {
  const text = message(e)
  if (text || !(e instanceof Error)) return text
  return SOLID_ERRORS.find(([c]) => e instanceof c)?.[1] ?? e.name
}

const failures = new WeakMap<Node, (e: unknown) => void>()
let elsewhere: (stack: string, e: unknown) => void = () => {}

/** el の中にスクリプトが描いた根で例外が出たとき、fn を呼ぶ。戻り値の関数で外す。 */
export const onFailureIn = (el: Element, fn: (e: unknown) => void) => {
  failures.set(el, fn)
  return () => void failures.delete(el)
}

/** onFailureIn で登録した要素の外に描いた根で例外が出たとき。stack は render を呼んだときの呼び出し履歴。 */
export const onFailureElsewhere = (fn: (stack: string, e: unknown) => void) => {
  elsewhere = fn
}

const failed = (el: Node, stack: string, e: unknown) => {
  for (let n: Node | null = el; n; n = n.parentNode) {
    const fn = failures.get(n)
    if (fn) return fn(e)
  }
  elsewhere(stack, e)
}

// 根の外へ抜けた例外は、本体を含む Solid 全体の反応を止める。プラグインの描く根を境界で包み、止まるのをその根だけにする。
// 表はすべてのプラグインで共通なので、どのスクリプトが描いたかは render を呼んだときの呼び出し履歴で見分ける。
// @solidjs/web の render は根を作ったあとの flush で、溜まっていた本体の計算もその場で流す。スクリプトは描く所の owner の中で
// render を呼ぶ。そのまま使うと本体の計算がその owner の中で動き、失敗がスクリプトの失敗になる。
// 根は呼んだ所の owner の下に作り（文脈を引き継ぐため）、流すのは owner の外で行う
const render: typeof web.render = (code, el, init, options) => {
  const stack = new Error().stack ?? ''
  let dispose: (() => void) | undefined
  web.registerDelegatedRoot(el)
  try {
    solid.createRoot(
      (d) => {
        dispose = d
        const onError: ClientErrorHook = (e, at) => {
          // 境界が捕まえたのは計算の途中なので、画面の状態を書き換えるのは抜けてからにする
          queueMicrotask(() => failed(el, stack, e))
          options?.onError?.(e, at)
        }
        const root = solid.getOwner()
        if (root) Reflect.set(root, ROOT_ERROR_HOOK, onError)
        const tree = solid.createComponent(solid.Errored, {
          fallback: null,
          get children() {
            return code()
          },
        })
        web.insert(el, () => tree, el.firstChild ? null : undefined, init, { schedule: true })
      },
      { id: options?.renderId },
    )
    solid.runWithOwner(null, () => solid.flush())
  } catch (e) {
    dispose?.()
    web.unregisterDelegatedRoot(el)
    throw e
  }
  return () => {
    dispose?.()
    web.unregisterDelegatedRoot(el)
    if ('replaceChildren' in el) el.replaceChildren()
  }
}

const modules: Record<SharedName, object> = {
  'solid-js': solid,
  '@solidjs/web': { ...web, render },
  '@patchouli/ui': ui,
  '@patchouli/motion': motion,
}

/** 表をグローバルに置く。何度呼んでもよい。 */
export const shareModules = () => {
  Reflect.set(globalThis, Symbol.for(SHARED_KEY), modules)
}
