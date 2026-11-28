import { setCover } from '@patchouli/ui'
import { coverPage } from '../media/WebPage/layer'

/*
 * 部品のライブラリへ本体の窓と外のページを渡す所。外郭を切り出すときは、ここを外郭へ移す。
 * 本体の画面は窓の Host をここから読み、窓ごとに HostProvider で渡す。
 */
export { type Host, HostProvider, MAIN_HOST, useHost } from '@patchouli/ui'

/** 部品が top layer に出した要素を、外のページより前に出す。最初の描画より前に呼ぶ。 */
export const connectUi = () => setCover(coverPage)
