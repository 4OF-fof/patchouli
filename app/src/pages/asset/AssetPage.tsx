import { type Accessor, Show, createEffect, createMemo, createSignal, onFlush } from 'solid-js'
import { useBackground, useEdits, useLibrary } from '../../app/services'
import { menuBelow, useItemMenu } from '../../media/Thumb/Thumb'
import type { Item, Library } from '../../model/library'
import { prefs, setPrefs } from '../../model/prefs'
import { useActions } from '../../shell/actions'
import { PageBar } from '@patchouli/frame'
import { IconButton, Slide } from '@patchouli/ui'
import { SideColumn } from '../item/SideColumn'
import { AssetInfo } from './AssetInfo'
import { assetIdOf, assetListOf, entryIndexOf, keepShown, listNow } from './position'
import { type PageSlots, Stage } from './Stage'
import { AHEAD, BEHIND } from './views'
import type { EntryView } from '../entry'
import { createEntrySource } from '../entry/source'
import type { AssetView } from '.'
import styles from './AssetPage.module.css'

/** 前後の並びと、出している位置 */
interface Strip {
  count: () => number
  index: () => number
  itemAt: (i: number) => Item | undefined
  go: (i: number) => void
}

function entryStrip(v: EntryView): Strip {
  const [index, setIndex] = entryIndexOf(v)
  return { count: () => v.items.length, index, itemAt: (i) => v.items[i], go: setIndex }
}

/** 素材の並びは、ライブラリが変わるたびに開いた一覧の条件で作り直す */
function assetStrip(v: AssetView, lib: Accessor<Library>): Strip {
  const [id, setId] = assetIdOf(v)
  const [list, setList] = assetListOf(v)
  createEffect(
    () => listNow(v, lib()),
    (ids) => {
      // 出している素材が消えたときは、keep が隣の素材の画面に替える
      if (!lib().byId.has(id())) return
      const prev = list()
      const next = keepShown(ids, prev, id())
      if (next.length !== prev.length || next.some((x, i) => x !== prev[i])) setList(next)
    },
  )
  const index = createMemo(() => list().indexOf(id()))
  return {
    count: () => list().length,
    index,
    itemAt: (i) => lib().byId.get(list()[i] ?? ''),
    go: (i) => setId(list()[i] ?? id()),
  }
}

/**
 * 素材の詳細。中央に素材を表示し、右の列で前後の項目へ移動しながら情報を編集する。
 * アーカイブの中のファイル（entry）も同じ形で表示し、そのときは編集しない。
 */
export function AssetPage(props: { view: AssetView | EntryView }) {
  const { lib } = useLibrary()
  const edits = useEdits()
  const background = useBackground()
  const itemMenu = useItemMenu()
  const v = props.view
  const bare = v.s === 'asset' && v.info === false
  const infoShown = () => !bare && prefs().assetInfo
  const entries = v.s === 'entry' ? v.items : undefined
  const outside = entries && createEntrySource(entries)
  const { count, index, itemAt, go } = v.s === 'entry' ? entryStrip(v) : assetStrip(v, lib)
  const it = () => itemAt(index())
  const pinned = () => {
    const a = it()
    return !!a && lib().pins.includes(a.id)
  }
  const canStep = (d: -1 | 1) => (prefs().wrap ? count() > 1 : index() + d >= 0 && index() + d < count())
  let heading: -1 | 1 = 1
  const step = (d: -1 | 1) => {
    if (!canStep(d)) return
    heading = d
    go((index() + d + count()) % count())
  }
  /** 進んでいる向きの先と、反対の向きの手前の素材。Stage が先に読んでおく */
  const near = createMemo(() => {
    const at = index()
    const n = count()
    const out: Item[] = []
    const add = (k: number) => {
      const i = prefs().wrap ? (((at + k) % n) + n) % n : at + k
      const a = i >= 0 && i < n && i !== at ? itemAt(i) : undefined
      if (a && !out.includes(a)) out.push(a)
    }
    for (let k = 1; k <= AHEAD; k++) add(heading * k)
    for (let k = 1; k <= BEHIND; k++) add(-heading * k)
    return out
  })
  const [slots, setSlots] = createSignal<PageSlots>()
  // 開いたときの素材だけ、指定の秒から再生する
  const start = () => (v.s === 'asset' && it()?.id === v.list[v.index] ? v.at : undefined)

  // 右の列は情報とスクリプトのペインで場所を分け合い、どれか 1 つを出す。出しているもののボタンを押すと列を閉じる
  const side = () => slots()?.side
  const pane = () => {
    const s = side()
    const id = s?.current()
    return id === undefined ? undefined : s?.panes().find((p) => p.id === id)
  }
  const openInfo = () => {
    if (!bare && !prefs().assetInfo) setPrefs({ assetInfo: true })
  }
  const toggle = (id: number | undefined) => {
    if (infoShown() && side()?.current() === id) {
      setPrefs({ assetInfo: false })
      return
    }
    side()?.pick(id)
    openInfo()
  }
  createEffect(side, (s) => {
    s?.onOpen(openInfo)
  })

  let name: HTMLInputElement | undefined
  const rename = () => {
    side()?.pick(undefined)
    openInfo()
    // 情報を出してから名前の欄を選ぶ
    onFlush(() => {
      name?.focus()
      name?.select()
    })
  }
  useActions(() => [
    { id: 'prev', label: '前の項目', keys: '←', enabled: () => canStep(-1), run: () => step(-1) },
    { id: 'next', label: '次の項目', keys: '→', enabled: () => canStep(1), run: () => step(1) },
    { id: 'info', label: '情報を表示 / 非表示', keys: 'I', enabled: () => !bare, run: () => toggle(undefined) },
    { id: 'rename', label: '名前を変更', keys: 'F2', enabled: () => !bare && !!it() && !outside, run: rename },
  ])
  createEffect(
    () => (outside ? undefined : it()?.id),
    (id) => (id ? background.openItem?.(id) : undefined),
  )

  return (
    <div class={styles.root}>
      <PageBar
        meta={
          <>
            <Show when={!outside && it()}>
              {(a) => (
                <IconButton
                  icon="pin"
                  label={pinned() ? 'ピン留めを解除' : 'ピン留め'}
                  pressed={pinned()}
                  fill
                  onClick={() => edits.togglePin(a().id)}
                />
              )}
            </Show>
            {slots()?.band.meta}
          </>
        }
        info={bare ? undefined : { shown: infoShown() && !pane(), onToggle: () => toggle(undefined) }}
        panes={
          bare
            ? undefined
            : side()
                ?.panes()
                .map((p) => ({
                  key: String(p.id),
                  icon: p.icon,
                  label: p.label,
                  shown: infoShown() && pane() === p,
                  onToggle: () => toggle(p.id),
                }))
        }
        lead={slots()?.band.tools}
      >
        <Show when={!outside && it()}>
          {(a) => (
            <IconButton
              icon="more"
              label="その他"
              aria-haspopup="menu"
              onClick={(e) => itemMenu?.open(a().id, menuBelow(e))}
            />
          )}
        </Show>
      </PageBar>
      <Show when={it()}>
        {(a) => (
          <>
            <Stage
              item={a()}
              start={start()}
              near={near()}
              heading={() => heading}
              onSlots={setSlots}
              outside={outside && { host: outside.host, openDefault: outside.openDefault(a().id) }}
            />
            <Slide open={infoShown()} from="right">
              <Show
                when={pane()}
                keyed
                fallback={
                  <AssetInfo
                    item={a()}
                    index={index()}
                    count={count()}
                    canStep={canStep}
                    onStep={step}
                    nameRef={(el) => (name = el)}
                    onOpenDefault={outside?.openDefault(a().id)}
                  />
                }
              >
                {(p) => <SideColumn label={p.label}>{p.body}</SideColumn>}
              </Show>
            </Slide>
          </>
        )}
      </Show>
    </div>
  )
}
