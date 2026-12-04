import { Show, createEffect, createMemo, createSignal, onFlush } from 'solid-js'
import { INFO_TAB } from '../../plugins/side'
import { useBackground, useEdits, useLibrary } from '../../app/services'
import { menuBelow, useItemMenu } from '../../media/Thumb/Thumb'
import type { Item } from '../../model/library'
import { prefs, setPrefs } from '../../model/prefs'
import { useActions } from '../../shell/actions'
import { PageBar } from '@patchouli/frame'
import { IconButton, Slide } from '@patchouli/ui'
import { AssetInfo } from './AssetInfo'
import { AssetSide } from './AssetSide'
import { assetIndexOf } from './position'
import { type PageSlots, Stage } from './Stage'
import { AHEAD, BEHIND } from './views'
import type { EntryView } from '../entry'
import { createEntrySource } from '../entry/source'
import type { AssetView } from '.'
import styles from './AssetPage.module.css'

const toggleInfo = () => setPrefs({ assetInfo: !prefs().assetInfo })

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
  const [index, setIndex] = assetIndexOf(v)
  const count = () => (v.s === 'entry' ? v.items.length : v.list.length)
  const itemAt = (i: number) => (v.s === 'entry' ? v.items[i] : lib().byId.get(v.list[i] ?? ''))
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
    setIndex((index() + d + count()) % count())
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
  const start = () => (v.s === 'asset' && index() === v.index ? v.at : undefined)

  // スクリプトが右の列のタブを出すよう頼んだら、列を閉じていれば開く
  createEffect(
    () => slots()?.side,
    (side) => {
      side?.onOpen(() => {
        if (!bare && !prefs().assetInfo) setPrefs({ assetInfo: true })
      })
    },
  )

  let name: HTMLInputElement | undefined
  const rename = () => {
    if (!infoShown()) setPrefs({ assetInfo: true })
    slots()?.side.pick(INFO_TAB)
    // 情報を出してから名前の欄を選ぶ
    onFlush(() => {
      name?.focus()
      name?.select()
    })
  }
  useActions(() => [
    { id: 'prev', label: '前の項目', keys: '←', enabled: () => canStep(-1), run: () => step(-1) },
    { id: 'next', label: '次の項目', keys: '→', enabled: () => canStep(1), run: () => step(1) },
    { id: 'info', label: '情報を表示 / 非表示', keys: 'I', enabled: () => !bare, run: toggleInfo },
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
        info={bare ? undefined : { shown: infoShown(), onToggle: toggleInfo }}
      >
        {slots()?.band.tools}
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
              <AssetSide
                side={slots()?.side}
                info={(fill) => (
                  <AssetInfo
                    item={a()}
                    index={index()}
                    count={count()}
                    canStep={canStep}
                    onStep={step}
                    nameRef={(el) => (name = el)}
                    onOpenDefault={outside?.openDefault(a().id)}
                    fill={fill}
                  />
                )}
              />
            </Slide>
          </>
        )}
      </Show>
    </div>
  )
}
