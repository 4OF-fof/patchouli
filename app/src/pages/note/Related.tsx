import { For, Match, Show, Switch, createEffect, createMemo, createSignal } from 'solid-js'
import { useBackend, useLibrary } from '../../app/services'
import type { ContentHit } from '../../backend/types'
import { Thumb } from '../../media/Thumb/Thumb'
import { type Item, thumbOf } from '../../model/library'
import { middleClick } from '../../shell/tabs/newTab'
import { IconButton } from '../../ui/Button/IconButton'
import { type ChoiceOption, Segmented } from '../../ui/Choice/Segmented'
import { Icon, type IconName } from '../../ui/Icon/Icon'
import { RelatedGraph } from './RelatedGraph'
import { type Dir, type Linked, type Near, hopsOf, linkedOf, nearLabel } from './links'
import styles from './Related.module.css'

export interface RelatedProps {
  note: Item
  body: string
  onOpen: (it: Item) => void
  onAddLink: (it: Item) => void
}

type Shown = 'graph' | 'list'

const VIEWS: ChoiceOption<Shown>[] = [
  { value: 'graph', label: '図' },
  { value: 'list', label: '一覧' },
]

const DIRS: Record<Dir, { icon: IconName; label: string }> = {
  both: { icon: 'links', label: '相互リンク' },
  out: { icon: 'goForward', label: 'このノートからのリンク' },
  in: { icon: 'goBack', label: 'このノートへのリンク' },
}

/** 本文の末尾に置く、リンク・内容が似ている項目・2hop。図と一覧を切り替えられる。 */
export function Related(props: RelatedProps) {
  const { lib } = useLibrary()
  const backend = useBackend()
  const [shown, setShown] = createSignal<Shown>('list')
  const linked = createMemo(() => linkedOf(lib(), props.note, props.body))
  const hops = createMemo(() => hopsOf(lib(), props.note, linked()))

  const [hits, setHits] = createSignal<{ id: string; hits: ContentHit[] }>()
  createEffect(
    () => props.note.id,
    (id) => {
      let live = true
      void backend.contentSearch?.near(id).then(
        (h) => live && setHits({ id, hits: h }),
        () => undefined,
      )
      return () => {
        live = false
      }
    },
  )
  const near = createMemo<Near[]>(() => {
    const h = hits()
    if (h?.id !== props.note.id) return []
    const skip = new Set(linked().map((l) => l.id))
    return h.hits.flatMap((x) => {
      const it = lib().byId.get(x.id)
      return it && !skip.has(it.id) ? [{ it, score: x.score }] : []
    })
  })
  const hopCount = () => hops().reduce((n, h) => n + h.items.length, 0)
  const count = () => linked().length + near().length + hopCount()
  const placeOf = (it: Item) => lib().placeName(it) ?? '所属なし'

  return (
    <section class={styles.root} aria-label="関連">
      <div class={styles.head}>
        <h2 class={styles.title}>
          関連<span class={styles.count}>{count()}</span>
        </h2>
        <Segmented label="表示方法" options={VIEWS} value={shown()} onChange={setShown} />
      </div>
      <Show
        when={shown() === 'list'}
        fallback={
          <RelatedGraph
            note={props.note}
            linked={linked()}
            near={near()}
            hops={hops()}
            placeOf={placeOf}
            onOpen={props.onOpen}
            onAddLink={props.onAddLink}
          />
        }
      >
        <div class={styles.group}>
          <h3 class={styles.caption}>
            リンク <span class={styles.tally}>{linked().length}</span>
          </h3>
          <Show when={linked().length} fallback={<span class={styles.none}>リンクはまだありません</span>}>
            <div class={styles.grid}>
              <For each={linked()}>{(l) => <LinkCard link={l} place={placeOf} onOpen={props.onOpen} />}</For>
            </div>
          </Show>
        </div>
        <Show when={near().length}>
          <div class={styles.group}>
            <div class={styles.captionRow}>
              <h3 class={styles.caption}>
                内容が似ている項目 <span class={styles.tally}>{near().length}</span>
              </h3>
              <span class={styles.why}>AI が本文と画像から検索しました</span>
            </div>
            <div class={styles.grid}>
              <For each={near()}>
                {(n) => (
                  <div class={styles.card} data-near>
                    <button
                      type="button"
                      class={styles.open}
                      onClick={() => props.onOpen(n.it)}
                      {...middleClick(() => props.onOpen(n.it))}
                    >
                      <Mark it={n.it} />
                      <span class={styles.text}>
                        <span class={styles.name}>{n.it.name}</span>
                        <span class={styles.sub}>
                          類似度：{nearLabel(n.score)}・{placeOf(n.it)}
                        </span>
                      </span>
                    </button>
                    <IconButton icon="plus" size="sm" label="リンクを追加" onClick={() => props.onAddLink(n.it)} />
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>
        <Show when={hops().length}>
          <div class={styles.group}>
            <h3 class={styles.caption}>
              2hop <span class={styles.tally}>{hopCount()}</span>
            </h3>
            <ul class={styles.tree}>
              <For each={hops()}>
                {(h) => (
                  <li>
                    <button
                      type="button"
                      class={styles.node}
                      data-via
                      onClick={() => props.onOpen(h.via)}
                      {...middleClick(() => props.onOpen(h.via))}
                    >
                      <Mark it={h.via} small />
                      <span class={styles.name}>{h.via.name}</span>
                    </button>
                    <ul class={styles.kids}>
                      <For each={h.items}>
                        {(it) => (
                          <li>
                            <button
                              type="button"
                              class={styles.node}
                              onClick={() => props.onOpen(it)}
                              {...middleClick(() => props.onOpen(it))}
                            >
                              <Mark it={it} small />
                              <span class={styles.name}>{it.name}</span>
                              <span class={styles.place}>{placeOf(it)}</span>
                            </button>
                          </li>
                        )}
                      </For>
                    </ul>
                  </li>
                )}
              </For>
            </ul>
          </div>
        </Show>
      </Show>
    </section>
  )
}

function LinkCard(props: { link: Linked; place: (it: Item) => string; onOpen: (it: Item) => void }) {
  const dir = () => DIRS[props.link.dir]
  const body = (it: Item | undefined) => (
    <>
      <Show when={it} fallback={<span class={styles.mark} />}>
        {(x) => <Mark it={x()} />}
      </Show>
      <span class={styles.text}>
        <span class={styles.name}>{props.link.name}</span>
        <span class={styles.sub}>{it ? props.place(it) : 'リンク切れ'}</span>
      </span>
      <span class={styles.dir} role="img" aria-label={dir().label} data-tip={dir().label}>
        <Icon name={dir().icon} size={14} />
      </span>
    </>
  )
  return (
    <Switch>
      <Match when={props.link.it}>
        {(it) => (
          <button
            type="button"
            class={[styles.card, styles.link]}
            onClick={() => props.onOpen(it())}
            {...middleClick(() => props.onOpen(it()))}
          >
            {body(it())}
          </button>
        )}
      </Match>
      <Match when={!props.link.it}>
        <div class={styles.card} data-broken>
          {body(undefined)}
        </div>
      </Match>
    </Switch>
  )
}

/** 項目の小さな印。素材はサムネイル、ノートはアイコン */
export function Mark(props: { it: Item; small?: boolean }) {
  return (
    <span class={styles.mark} data-small={props.small || undefined}>
      <Show when={!props.it.note} fallback={<Icon name="note" size={14} />}>
        <Thumb {...thumbOf(props.it)} menu={false} class={styles.thumb} />
      </Show>
    </span>
  )
}
