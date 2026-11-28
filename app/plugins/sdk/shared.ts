/*
 * アプリ本体からスクリプトへ渡すモジュール。本体とプラグインで Solid の実体を 1 つにし、本体の部品をプラグインでも使うため、
 * スクリプトはこれらを本体が読み込んだものから実行時に受け取る。
 * cli.ts の build はここに挙げた名前の import を本体の表への参照に書き換える。表は本体の src/plugins/shared.ts が作る。
 * 渡すモジュールを増やすときは SHARED と本体の表に名前を足す。
 */

/** 本体から受け取るモジュールの名前。 */
export const SHARED = ['solid-js', '@solidjs/web', '@patchouli/ui', '@patchouli/motion'] as const

export type SharedName = (typeof SHARED)[number]

/** 同梱すると本体と別の実体になるため、build で import をエラーにするパッケージ。SHARED の名前のサブパスもエラーになる。 */
export const UNSHARED = ['@solidjs/signals'] as const

/** 本体が表を置くグローバルの名前。表は名前 → モジュールの名前空間の形で globalThis[Symbol.for(SHARED_KEY)] に置く。 */
export const SHARED_KEY = 'patchouli.modules'
