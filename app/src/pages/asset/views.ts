import type { Item } from '../../model/library'
import type { ItemView } from '../../plugins/types'

/** 進んでいる向きに先に読んでおく数と、反対の向きに読んでおく数。押し続けて送っても、普通の画像なら待たずに出せるだけ読む。 */
export const AHEAD = 3
export const BEHIND = 1
/** 覚えておく素材の数。先に読んだ分と、いま出しているもの・直前に出していたものが入るようにする。 */
const KEEP = 8

const revoke = (v: ItemView | null) => {
  if (v?.kind === 'image' && v.url?.startsWith('blob:')) URL.revokeObjectURL(v.url)
}

interface Got {
  view: Promise<ItemView | null>
  /** 読み込みと展開を済ませた画像。参照を持っている間は、同じ src の画像をすぐに描ける。 */
  img?: HTMLImageElement
}

/** 素材の表示方法と画像を、出す前に読んでおく。読んだものは新しく使った順に KEEP 件まで残し、外したものの blob は解放する。 */
export function createViews(view: (id: string) => Promise<ItemView | null>) {
  const got = new Map<string, Got>()
  const take = (id: string) => {
    let g = got.get(id)
    if (g) got.delete(id)
    else {
      const entry: Got = {
        view: view(id).then(
          (v) => v ?? null,
          () => {
            if (got.get(id) === entry) got.delete(id)
            return null
          },
        ),
      }
      g = entry
    }
    got.set(id, g)
    for (const [old, x] of got) {
      if (got.size <= KEEP) break
      got.delete(old)
      void x.view.then(revoke)
    }
    return g
  }
  return {
    view: (id: string) => take(id).view,
    /** items の表示方法を読み、画像は読み込みと展開まで済ませておく。 */
    warm(items: Item[]) {
      for (const a of items) {
        const g = take(a.id)
        void g.view.then((v) => {
          const src = v?.kind === 'image' && (v.url || a.src)
          if (!src || g.img || got.get(a.id) !== g) return
          const img = new Image()
          img.src = src
          g.img = img
          img.decode().catch(() => undefined)
        })
      }
    },
    clear() {
      for (const g of got.values()) void g.view.then(revoke)
      got.clear()
    },
  }
}
