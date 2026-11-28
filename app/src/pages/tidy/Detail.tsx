import { For, Show, createSignal } from 'solid-js'
import { useEdits, useLibrary, useNav } from '../../app/services'
import { Thumb } from '../../media/Thumb/Thumb'
import { type Item, placeOf, samePlace, thumbOf } from '../../model/library'
import { bytes } from '../../model/units'
import { Button } from '../../ui/Button/Button'
import { IconButton } from '../../ui/Button/IconButton'
import { Chip } from '../../ui/Chip/Chip'
import { Icon } from '../../ui/Icon/Icon'
import { Kbd } from '../../ui/Kbd/Kbd'
import { TagPicker } from '../../ui/TagPicker/TagPicker'
import { kindOf, useDetails } from '../item/fields'
import { byLabel, pct, timeOf } from './format'
import { PlacePicker } from './PlacePicker'
import type { Draft } from './TidyPage'
import styles from './Detail.module.css'

export interface DetailProps {
  item: Item
  /** 表の中の行の番号（aria-rowindex） */
  index: number
  draft: Draft
  canApprove: boolean
  onEdit: (f: (d: Draft) => void) => void
  onApprove: () => void
  onReject: () => void
}

/** 確度の棒。p がなければ場所だけ空ける */
function Bar(props: { p?: number | null }) {
  return (
    <span
      class={styles.bar}
      aria-hidden="true"
      data-none={props.p == null ? '' : undefined}
      style={{ '--p': `${pct(props.p ?? 0)}%` }}
    />
  )
}

/** 展開した行。所属とタグの提案を見て、承認するか却下する。 */
export function Detail(props: DetailProps) {
  const { lib } = useLibrary()
  const edits = useEdits()
  const nav = useNav()
  const details = useDetails(() => props.item.id)
  const [picking, setPicking] = createSignal(false)
  const [tagging, setTagging] = createSignal(false)
  let placeButton!: HTMLButtonElement
  let add!: HTMLSpanElement
  const s = () => props.item.suggestion
  const facts = () => {
    const d = details()
    return [
      kindOf(lib(), props.item),
      d && !d.url ? bytes(d.size) : '',
      byLabel(s()?.by ?? 'ai'),
      timeOf(lib().today, s()?.at ?? 0),
    ]
      .filter(Boolean)
      .join('・')
  }
  const placeName = () => lib().placeName(props.draft.place ?? placeOf(props.item)) ?? '所属なし'
  const placeNote = () => {
    if (!props.draft.place) return '変更なし'
    return props.draft.placeP === undefined ? '手動で変更' : `確度 ${pct(props.draft.placeP)}%`
  }
  const on = () => props.draft.tags.filter((t) => t.on)
  const off = () => props.draft.tags.filter((t) => !t.on)
  const setTag = (tag: string, value: boolean) =>
    props.onEdit((d) => {
      const k = d.tags.findIndex((t) => t.tag === tag)
      const t = d.tags[k]
      if (!t) {
        if (value) d.tags.push({ tag, p: null, on: true, manual: true })
      } else if (!value && t.manual) d.tags.splice(k, 1)
      else t.on = value
    })

  return (
    <div
      role="row"
      aria-selected="true"
      aria-expanded="true"
      aria-rowindex={props.index}
      data-row={props.item.id}
      class={styles.root}
    >
      <div role="gridcell" class={styles.summary}>
        <button
          type="button"
          class={styles.big}
          aria-label={`「${props.item.name}」を重ねて表示`}
          onClick={() => {
            nav.setPeekUrl(undefined)
            nav.setPeek(props.item.id, { info: false })
          }}
        >
          <Thumb {...thumbOf(props.item, 'L')} fit="contain" />
        </button>
        <span class={styles.name}>{props.item.name}</span>
        <span class={styles.facts}>{facts()}</span>
      </div>
      <div role="gridcell" class={styles.fields}>
        <span class={styles.label}>所属</span>
        <div class={styles.line}>
          <span class={styles.chipCol}>
            <button
              ref={placeButton}
              type="button"
              class={styles.place}
              data-unchanged={props.draft.place ? undefined : ''}
              aria-haspopup="dialog"
              aria-expanded={picking() ? 'true' : 'false'}
              aria-label={`所属を変更：${placeName()}`}
              onClick={() => setPicking(!picking())}
            >
              <span class={styles.placeName}>{placeName()}</span>
              <Icon name="chevronDown" size={12} />
            </button>
          </span>
          <Bar p={props.draft.place ? props.draft.placeP : undefined} />
          <span class={styles.note}>{placeNote()}</span>
          <Show when={props.draft.place}>
            <IconButton
              icon="close"
              size="sm"
              label="所属の提案を除外"
              onClick={() =>
                props.onEdit((d) => {
                  d.place = undefined
                  d.placeP = undefined
                })
              }
            />
          </Show>
        </div>
        <PlacePicker
          open={picking()}
          onClose={() => setPicking(false)}
          anchor={placeButton}
          candidates={(s()?.places ?? []).map((x) => ({ place: placeOf(x), p: x.p }))}
          current={props.draft.place ?? placeOf(props.item)}
          onPick={(o) =>
            props.onEdit((d) => {
              const same = samePlace(o.place, placeOf(props.item))
              d.place = same ? undefined : o.place
              d.placeP = same ? undefined : o.p
            })
          }
        />
        <span class={styles.label}>タグ</span>
        <div class={styles.stack}>
          <For each={on()}>
            {(t) => (
              <div class={styles.line}>
                <span class={styles.chipCol}>
                  <Chip kind="tag"># {t.tag}</Chip>
                </span>
                <Bar p={t.manual ? undefined : t.p} />
                <span class={styles.note}>
                  {t.manual ? '手動で追加' : t.p === null ? '新しいタグ' : `確度 ${pct(t.p)}%`}
                </span>
                <IconButton
                  icon="close"
                  size="sm"
                  label={`タグ「${t.tag}」を除外`}
                  onClick={() => setTag(t.tag, false)}
                />
              </div>
            )}
          </For>
          <div class={styles.line}>
            <span ref={add} class={styles.add}>
              <Chip kind="candidate" onClick={() => setTagging(!tagging())}>
                追加
              </Chip>
            </span>
          </div>
          <TagPicker
            open={tagging()}
            onClose={() => setTagging(false)}
            anchor={add}
            tags={edits.allTags()}
            recent={edits.recentTags()}
            suggested={props.draft.tags.filter((t) => !t.manual).map((t) => t.tag)}
            state={(t) => (on().some((x) => x.tag === t) ? 'on' : 'off')}
            onToggle={setTag}
          />
        </div>
        <Show when={off().length}>
          <span class={styles.label}>候補</span>
          <div class={styles.candidates}>
            <For each={off()}>
              {(t) => (
                <Chip kind="candidate" onClick={() => setTag(t.tag, true)}>
                  <Icon name="plus" size={12} /># {t.tag}
                  <span class={styles.candidateP}>{t.p === null ? '新しいタグ' : `${pct(t.p)}%`}</span>
                </Chip>
              )}
            </For>
          </div>
        </Show>
      </div>
      <div role="gridcell" class={styles.actions}>
        <Button variant="primary" disabled={!props.canApprove} onClick={() => props.onApprove()}>
          承認
          <Kbd keys="Enter" />
        </Button>
        <Button onClick={() => props.onReject()}>
          却下
          <Kbd keys="Delete" />
        </Button>
      </div>
    </div>
  )
}
