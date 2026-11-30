import { type Accessor, For, Show, createEffect, createMemo, createSignal, onSettled } from 'solid-js'
import { useLibrary, useNav } from '../../app/services'
import type { Tab } from '../../app/view'
import type { Folder } from '../../model/folder'
import type { Item } from '../../model/library'
import { itemIcon } from '../../shell/overlays/ItemMenu'
import { usePage } from '../../shell/page'
import { Icon, IconButton, type IconName, ariaBool } from '@patchouli/ui'
import styles from './LibraryTree.module.css'

type Row = { key: string; depth: number } & (
  | { folder: Folder; open: boolean; count: number }
  | { item: Item; /** 同じ所に並ぶ項目。前後の項目への移動に使う */ list: string[] }
)

/** 開いたフォルダとスクロールの位置。画面を移ると木を作り直すので、タブごとに覚える */
interface TreeState {
  open: Accessor<ReadonlySet<string>>
  setOpen: (s: ReadonlySet<string>) => void
  top: number
}

const states = new WeakMap<Tab, TreeState>()

const stateOf = (t: Tab | undefined): TreeState => {
  const known = t && states.get(t)
  if (known) return known
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set())
  const s: TreeState = { open, setOpen, top: 0 }
  if (t) states.set(t, s)
  return s
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ja', { numeric: true })

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const xs = m.get(k)
  if (xs) xs.push(v)
  else m.set(k, [v])
}

/** 前後に余分に描く行の数。速くスクロールしても行が欠けて見えないようにする */
const OVERSCAN = 8

/**
 * ライブラリの印のないフォルダと項目の木。サイドバーの「画面ごとの表示」に置く。拡張フォルダは行にせず、中身をその外側に並べる。
 * フォルダの行は開閉の印で中を出し、名前でフォルダの画面を開く。current のフォルダは印を付け、上のフォルダを開いて見える所まで動かす
 */
export function LibraryTree(props: { current?: string; onMenu?: (e: MouseEvent, f: Folder) => void }) {
  const page = usePage()
  const nav = useNav()
  const { lib } = useLibrary()
  const st = stateOf(page.tab)

  const shape = createMemo(() => {
    const l = lib()
    const plainOf = (id: string | null) => (id ? (l.folderPath(id).findLast((f) => f.type === null)?.id ?? null) : null)
    const plain = l.folders.filter((f) => f.type === null)
    const folders = new Map<string | null, Folder[]>()
    const items = new Map<string | null, Item[]>()
    for (const f of plain) push(folders, plainOf(f.parent), f)
    for (const it of l.items) push(items, plainOf(it.folder), it)
    for (const xs of folders.values()) xs.sort(byName)
    for (const xs of items.values()) xs.sort(byName)
    const counts = new Map<string, number>()
    const count = (id: string): number => {
      const known = counts.get(id)
      if (known !== undefined) return known
      let n = items.get(id)?.length ?? 0
      for (const g of folders.get(id) ?? []) n += count(g.id)
      counts.set(id, n)
      return n
    }
    for (const f of plain) count(f.id)
    return { folders, items, counts }
  })

  const rows = createMemo(() => {
    const { folders, items, counts } = shape()
    const open = st.open()
    const out: Row[] = []
    const walk = (parent: string | null, depth: number) => {
      for (const g of folders.get(parent) ?? []) {
        const o = open.has(g.id)
        out.push({ key: `g:${g.id}`, depth, folder: g, open: o, count: counts.get(g.id) ?? 0 })
        if (o) walk(g.id, depth + 1)
      }
      const here = items.get(parent) ?? []
      const list = here.map((it) => it.id)
      for (const it of here) out.push({ key: `i:${it.id}`, depth, item: it, list })
    }
    walk(null, 0)
    return out
  })

  const toggle = (id: string) => {
    const next = new Set(st.open())
    if (!next.delete(id)) next.add(id)
    st.setOpen(next)
  }

  const go = (r: Row, e: MouseEvent) => {
    const newTab = e.ctrlKey || e.metaKey || e.button === 1
    if ('folder' in r) {
      if (r.folder.id === props.current && !newTab) toggle(r.folder.id)
      else page.open({ s: 'folder', id: r.folder.id }, { newTab })
      return
    }
    const v = nav.itemView(r.item.id, r.list)
    if (v) page.open(v, { newTab })
  }

  let scroller!: HTMLDivElement
  const [top, setTop] = createSignal(0)
  const [height, setHeight] = createSignal(0)
  const [rowH, setRowH] = createSignal(1)
  const shown = createMemo(() => {
    const h = rowH()
    const all = rows()
    const from = Math.max(0, Math.floor(top() / h) - OVERSCAN)
    const to = Math.min(all.length, Math.ceil((top() + height()) / h) + OVERSCAN)
    return all.slice(from, to).map((r, i) => ({ r, at: (from + i) * h }))
  })
  // 入れ物はサイドバーを閉じたりタブを替えたりすると外されてスクロールの位置を失うので、見えるようになったら戻す
  onSettled(() => {
    const ro = new ResizeObserver(() => {
      const h = scroller.clientHeight
      setRowH(parseFloat(getComputedStyle(scroller).getPropertyValue('--row')) || 1)
      if (h > 0 && height() === 0) scroller.scrollTop = st.top
      setHeight(h)
      setTop(scroller.scrollTop)
    })
    ro.observe(scroller)
    return () => ro.disconnect()
  })
  const onScroll = () => {
    if (!scroller.clientHeight) return
    st.top = scroller.scrollTop
    setTop(scroller.scrollTop)
  }

  createEffect(
    () => props.current,
    (id) => {
      if (!id) return
      const next = new Set(st.open())
      for (const f of lib().folderPath(id)) if (f.type === null) next.add(f.id)
      if (next.size !== st.open().size) st.setOpen(next)
    },
  )
  let revealed: string | undefined
  createEffect(
    () => ({ id: props.current, list: rows(), h: height(), rh: rowH() }),
    ({ id, list, h, rh }) => {
      if (!id || id === revealed || !h) return
      const i = list.findIndex((r) => 'folder' in r && r.folder.id === id)
      if (i < 0) return
      revealed = id
      const y = i * rh
      if (y < scroller.scrollTop || y + rh > scroller.scrollTop + h) scroller.scrollTop = y - (h - rh) / 2
    },
  )

  return (
    <div class={styles.root}>
      <div class={styles.head}>
        <span class={styles.title}>すべて</span>
        <IconButton
          size="sm"
          icon="collapse"
          label="すべて閉じる"
          disabled={!st.open().size}
          onClick={() => st.setOpen(new Set())}
        />
      </div>
      <div ref={scroller} class={styles.tree} onScroll={onScroll}>
        <Show when={rows().length} fallback={<p class={styles.empty}>まだ項目がありません</p>}>
          <div class={styles.rows} style={{ height: `${rows().length * rowH()}px` }}>
            <For each={shown()} keyed={false}>
              {(x) => {
                const row = () => x().r
                const folder = () => {
                  const r = row()
                  return 'folder' in r ? r : undefined
                }
                const name = () => {
                  const r = row()
                  return 'folder' in r ? r.folder.name : r.item.name
                }
                const icon = (): IconName => {
                  const r = row()
                  return 'folder' in r ? 'group' : itemIcon(r.item)
                }
                return (
                  <div
                    class={styles.row}
                    style={{ transform: `translateY(${x().at}px)`, '--depth': row().depth }}
                    data-current={(props.current !== undefined && folder()?.folder.id === props.current) || undefined}
                    onContextMenu={(e) => {
                      const g = folder()
                      if (g) props.onMenu?.(e, g.folder)
                    }}
                  >
                    <Show when={folder()} fallback={<span class={styles.gap} />}>
                      {(g) => (
                        <button
                          type="button"
                          class={styles.twist}
                          aria-label={g().open ? '閉じる' : '開く'}
                          aria-expanded={ariaBool(g().open)}
                          onClick={() => toggle(g().folder.id)}
                        >
                          <Icon name={g().open ? 'chevronDown' : 'chevron'} size={12} />
                        </button>
                      )}
                    </Show>
                    <button
                      type="button"
                      class={styles.name}
                      onClick={(e) => go(row(), e)}
                      onAuxClick={(e) => {
                        if (e.button === 1) go(row(), e)
                      }}
                    >
                      <Icon name={icon()} size={14} class={styles.icon} />
                      <span class={styles.label}>{name()}</span>
                      <Show when={folder()}>{(g) => <span class={styles.count}>{g().count}</span>}</Show>
                    </button>
                  </div>
                )
              }}
            </For>
          </div>
        </Show>
      </div>
    </div>
  )
}
