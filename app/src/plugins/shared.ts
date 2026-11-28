/*
 * プラグインのスクリプトへ渡すモジュールの表。名前の一覧は SDK の shared.ts にある。
 * スクリプトの import は build で globalThis[Symbol.for(SHARED_KEY)][名前] への参照に書き換わるので、スクリプトを読み込む前に表を置く。
 */
import * as solid from 'solid-js'
import * as web from '@solidjs/web'
import * as motion from '@patchouli/motion'
import * as ui from '@patchouli/ui'
import { SHARED_KEY, type SharedName } from '../../plugins/sdk/shared'

const modules: Record<SharedName, object> = {
  'solid-js': solid,
  '@solidjs/web': web,
  '@patchouli/ui': ui,
  '@patchouli/motion': motion,
}

/** 表をグローバルに置く。何度呼んでもよい。 */
export const shareModules = () => {
  Reflect.set(globalThis, Symbol.for(SHARED_KEY), modules)
}
