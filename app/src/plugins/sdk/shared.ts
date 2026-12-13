/* 旧画面がプラグインのスクリプトへ渡していたモジュール。表は src/plugins/shared.ts が作る。旧画面と一緒に消す。 */

/** 本体から受け取るモジュールの名前。 */
export const SHARED = ['solid-js', '@solidjs/web', '@patchouli/ui', '@patchouli/motion'] as const

export type SharedName = (typeof SHARED)[number]

/** 同梱すると本体と別の実体になるため、build で import をエラーにするパッケージ。SHARED の名前のサブパスもエラーになる。 */
export const UNSHARED = ['@solidjs/signals'] as const

/** 本体が表を置くグローバルの名前。表は名前 → モジュールの名前空間の形で globalThis[Symbol.for(SHARED_KEY)] に置く。 */
export const SHARED_KEY = 'patchouli.modules'
