import { type Accessor, createSignal } from 'solid-js'
import type { Backend } from '../backend'
import type { UrlPreview } from '../editor/NoteEditor'
import type { Selection } from './selection'
import type { ToastLevel } from '@patchouli/ui'
import type { Item, Library } from '../model/library'
import { flush as flushWrites } from '../model/persist'
import type { View } from './view'
import { embedOf as embedFor } from '../editor/embed'
import { messageOf } from './notice'

/** 待っている書き込みを終えてから読み込み直す。 */
export const reload = () => void flushWrites().finally(() => window.location.reload())

export interface ItemActionsDeps {
  backend: Backend
  /** 画面が読む形のライブラリ。 */
  lib: Accessor<Library>
  selection: Selection
  go: (v: View) => void
  notify: (message: string, level: ToastLevel) => void
  failOpen: (e: unknown) => void
}

/** anchor はメニューを開いたボタン。開いている間にもう一度押すと閉じる。 */
export interface MenuAt {
  x: number
  y: number
  anchor?: Element
  /** 一覧のカードから開いたとき。一覧で効くショートカットをメニューに出す */
  list?: boolean
  /** メニューを出さずに、名前の変更から始める */
  rename?: boolean
}

/** 項目の右クリックのメニューと、項目の表示・埋め込み・URL を開く口。 */
export function createItemActions(d: ItemActionsDeps) {
  const { backend, lib, selection, go, notify, failOpen } = d
  const copy = (text: string, done: string) =>
    navigator.clipboard.writeText(text).then(
      () => notify(done, 'success'),
      (e: unknown) => notify(`コピーに失敗しました：${messageOf(e)}`, 'error'),
    )
  const [menu, setMenu] = createSignal<MenuAt & { ids: string[] }>()
  // 選んでいないものを右クリックしたときは、選択を外してそれだけにかける
  const openMenu = (id: string, at: MenuAt) => {
    if (at.anchor && menu()?.anchor === at.anchor) {
      setMenu(undefined)
      return
    }
    const ids = selection.has(id) && !at.rename ? selection.ids() : [id]
    if (!selection.has(id) && !at.rename) selection.clear()
    setMenu({ ids, ...at })
  }
  const embedHost = () => ({
    format: (ext: string) => lib().formats.get(ext),
    view: backend.itemView,
    waveform: backend.waveform,
    linkPage: backend.linkPage,
  })
  const embedOf = (it: Item) => embedFor(it, embedHost())
  const urlPreviewOf = async (url: string): Promise<UrlPreview> => {
    const [page, thumb] = await Promise.all([
      backend.linkPage?.(url).catch(() => undefined),
      backend.linkThumb?.(url).catch(() => undefined),
    ])
    return { title: page?.title, thumb }
  }
  /** 設定に合わせて、内蔵ブラウザか既定のアプリで開く。内蔵ブラウザの画面は web で開く。 */
  const openUrl = async (url: string, web: (v: View) => void = go) => {
    const s = await backend.appSettings?.get().catch(() => undefined)
    if (s?.linkOpen === 'builtin' || !backend.openUrl) web({ s: 'web', url })
    else await backend.openUrl(url).catch(failOpen)
  }
  const viewHost = backend.itemView && {
    view: backend.itemView,
    waveform: backend.waveform,
    details: backend.itemDetails,
    linkPage: backend.linkPage,
    browser: backend.browser,
    openUrl: backend.openUrl && ((url: string) => void backend.openUrl?.(url).catch(failOpen)),
    openLink: (url: string, web?: (v: View) => void) => void openUrl(url, web),
  }
  return { copy, menu, setMenu, openMenu, embedHost, embedOf, urlPreviewOf, viewHost }
}
