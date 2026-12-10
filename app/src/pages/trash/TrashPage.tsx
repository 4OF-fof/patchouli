import { Show, createMemo } from 'solid-js'
import { useBackend, useEdits, useLibrary } from '../../app/services'
import { createSelection } from '../../app/selection'
import type { Trashed } from '../../backend'
import { JustifiedList } from '../../media/JustifiedList/JustifiedList'
import { SelectArea, SelectionProvider } from '../../media/Selection/Selection'
import { ItemMenuProvider } from '../../media/Thumb/Thumb'
import { touchedLabel } from '../../model/library'
import { cardGapOf, cardSizeOf } from '../../model/prefs'
import { PageBar } from '@patchouli/frame'
import { Presence } from '@patchouli/motion'
import { Button, EmptyState, useActive } from '@patchouli/ui'
import { useOverlay } from '../../shell/overlay'
import { SelectionBar } from '../../shell/selection/SelectionBar'
import { Tile } from '../collection/Tile'
import styles from '../collection/Collection.module.css'
import own from './TrashPage.module.css'

const size = () => cardSizeOf('trash')

/** カードの下に出す名前・元の場所・削除した日時。 */
const caption = (t: Trashed) => (
  <span class={own.caption}>
    <span class={own.name}>{t.item.name}</span>
    <span class={own.meta}>{t.place || 'フォルダなし'}</span>
    <span class={own.meta}>{touchedLabel(new Date(), t.at)}</span>
  </span>
)

/**
 * 削除済み。カードは選択するだけで開かず、選んだものを下の帯から元に戻すか完全に削除する。
 * 選択はほかの画面の項目と混ざらないよう、この画面で別に持つ。
 */
export function TrashPage() {
  const backend = useBackend()
  const { trashed } = useLibrary()
  const { restoreTrashed, purgeTrashed } = useEdits()
  const overlay = useOverlay()
  const active = useActive()
  const sel = createSelection(purgeTrashed && (() => void purge(picked())))
  // カードの ID は削除済みの中の名前にする。同じ ID の項目が 2 つ残っていることもある
  const cards = createMemo(() => trashed().map((t) => ({ ...t.item, id: t.key })))
  const byKey = createMemo(() => new Map(trashed().map((t) => [t.key, t])))
  const picked = () => sel.ids().filter((k) => byKey().has(k))
  const order = () => cards().map((c) => c.id)

  const restore = async (keys: string[]) => {
    sel.clear()
    await restoreTrashed?.(keys)
  }
  const purge = async (keys: string[]) => {
    if (!keys.length) return
    const ok =
      !backend.sealed ||
      (await overlay.confirm({
        title: keys.length > 1 ? `${keys.length} 件の項目を完全に削除しますか？` : '項目を完全に削除しますか？',
        description: 'この操作は元に戻せません',
        confirmLabel: '完全に削除',
        danger: true,
      }))
    if (!ok) return
    sel.clear()
    await purgeTrashed?.(keys)
  }
  const purgeAll = async () => {
    const ok = await overlay.confirm({
      title: `削除済みの ${trashed().length} 件をすべて完全に削除しますか？`,
      description: backend.sealed ? 'この操作は元に戻せません' : 'OS のごみ箱に移動します',
      confirmLabel: 'すべて完全に削除',
      danger: true,
    })
    if (!ok) return
    sel.clear()
    await purgeTrashed?.()
  }

  let scroll!: HTMLDivElement
  return (
    <div class={styles.root}>
      <PageBar meta={trashed().length ? `${trashed().length} 件` : ''}>
        <Show when={purgeTrashed && trashed().length}>
          <Button size="sm" variant="danger" icon="trash" onClick={() => void purgeAll()}>
            すべて完全に削除
          </Button>
        </Show>
      </PageBar>
      <div ref={scroll} class={styles.main}>
        <SelectionProvider value={sel}>
          <ItemMenuProvider value={null}>
            <SelectArea class={styles.content} order={order}>
              <Show
                when={cards().length}
                fallback={<EmptyState class={styles.empty} icon="trash" text="削除済みの項目はありません" />}
              >
                <JustifiedList
                  scroll={() => scroll}
                  items={cards()}
                  ratio={(it) => it.ratio}
                  key={(it) => it.id}
                  height={size()}
                  gap={cardGapOf(size())}
                >
                  {(it) => (
                    <Tile
                      item={it}
                      size={size()}
                      onOpen={() => sel.toggle(it.id)}
                      caption={<Show when={byKey().get(it.id)}>{(t) => caption(t())}</Show>}
                    />
                  )}
                </JustifiedList>
              </Show>
            </SelectArea>
          </ItemMenuProvider>
        </SelectionProvider>
      </div>
      <Presence when={active() && picked().length}>
        {(n) => (
          <SelectionBar count={n()} onClear={() => sel.clear()}>
            <Show when={restoreTrashed}>
              <Button size="sm" variant="quiet" icon="undo" onClick={() => void restore(picked())}>
                元に戻す
              </Button>
            </Show>
            <Show when={purgeTrashed}>
              <Button size="sm" variant="quiet" icon="trash" onClick={() => void purge(picked())}>
                完全に削除
              </Button>
            </Show>
          </SelectionBar>
        )}
      </Presence>
    </div>
  )
}
