import { For, Show, createEffect, createMemo, createSignal } from 'solid-js'
import { useEdits, useLibrary } from '../../app/services'
import { type Place, samePlace } from '../../model/library'
import { type Align, Icon, type IconName, Input, Popover, type Side, rove } from '@patchouli/ui'
import { allPlaces, foldPath, pathOf, resolvePath } from './places'
import styles from './PlacePicker.module.css'

export interface PlaceOption {
  place: Place
  /** 候補のときの確度（0〜1） */
  p?: number
}

export interface PlaceChoiceProps {
  /** 提案の候補。すべてのフォルダより先に出す */
  candidates?: PlaceOption[]
  /** 対象の項目が入っているフォルダ。1 つならチェックを、2 つ以上なら一部の印を付ける */
  current: Place[]
  onPick: (o: PlaceOption) => void
}

export interface PlacePickerProps extends PlaceChoiceProps {
  open: boolean
  onClose: () => void
  anchor?: Element
  /** 右クリックした位置など、要素のない場所に出すとき */
  at?: { x: number; y: number }
  side?: Side
  align?: Align
}

type State = 'on' | 'off' | 'mixed'

/** フォルダを選ぶポップオーバー。 */
export function PlacePicker(props: PlacePickerProps) {
  return (
    <Popover
      open={props.open}
      onClose={props.onClose}
      anchor={props.anchor}
      at={props.at}
      side={props.side ?? 'bottom'}
      align={props.align ?? 'start'}
      role="dialog"
      aria-label="フォルダを選択"
      onOpen={(el) => el.querySelector('input')?.focus()}
    >
      <PlaceChoice
        open={props.open}
        candidates={props.candidates}
        current={props.current}
        onPick={(o) => {
          props.onPick(o)
          props.onClose()
        }}
      />
    </Popover>
  )
}

/**
 * フォルダを選ぶ検索欄と一覧。欄に入力した名前のフォルダがなければ作成できる。
 * 閉じても残す所では open を渡し、閉じたときに入力を消す。
 */
export function PlaceChoice(props: PlaceChoiceProps & { open?: boolean }) {
  const { lib } = useLibrary()
  const edits = useEdits()
  const [query, setQuery] = createSignal('')
  const [creating, setCreating] = createSignal(false)
  let input: HTMLInputElement | undefined
  let list!: HTMLDivElement
  const nameOf = (p: Place) => lib().placeName(p) ?? 'フォルダなし'
  const iconOf = (p: Place): IconName => {
    const f = p.folder ? lib().folderBy.get(p.folder) : undefined
    return !f ? 'box' : f.type === null ? 'folder' : 'project'
  }
  const q = () => foldPath(query())
  const hit = (p: Place) => !q() || foldPath(nameOf(p)).includes(q())
  const candidates = () => (props.candidates ?? []).filter((o) => hit(o.place))
  const all = createMemo(() => allPlaces(lib()).filter(hit))
  const fresh = createMemo(() => {
    const path = pathOf(query())
    if (!path || all().some((p) => foldPath(nameOf(p)) === q())) return undefined
    const { at, rest } = resolvePath(lib(), path)
    if (!rest.length || !edits.createPlace) return undefined
    const icon: IconName = !at && rest.length === 1 ? 'project' : 'folder'
    return { path, label: path.join(' / '), icon }
  })
  const state = (p: Place): State =>
    props.current.some((c) => samePlace(c, p)) ? (props.current.length > 1 ? 'mixed' : 'on') : 'off'
  const rows = () => [...list.querySelectorAll<HTMLElement>('button')]
  const onKeyDown = (e: KeyboardEvent) => rove(e, rows(), { before: input })
  createEffect(
    () => props.open,
    (open) => {
      if (!open) setQuery('')
    },
    { defer: true },
  )
  const pick = (o: PlaceOption) => props.onPick(o)
  const create = async () => {
    const f = fresh()
    const make = edits.createPlace
    if (!f || !make || creating()) return
    setCreating(true)
    const place = await make(f.path)
    setCreating(false)
    if (place) pick({ place })
  }
  const row = (o: PlaceOption) => (
    <button
      type="button"
      class={styles.row}
      data-state={state(o.place)}
      aria-current={state(o.place) === 'on' ? 'true' : undefined}
      aria-label={state(o.place) === 'mixed' ? `${nameOf(o.place)}（一部の項目のフォルダ）` : undefined}
      onClick={() => pick(o)}
    >
      <Icon name={state(o.place) === 'mixed' ? 'minus' : 'check'} size={12} class={styles.check} />
      <Icon name={iconOf(o.place)} size={14} class={styles.kind} />
      <span class={styles.name}>{nameOf(o.place)}</span>
      <Show when={o.p !== undefined}>
        <span class={styles.sub}>{Math.round((o.p ?? 0) * 100)}%</span>
      </Show>
    </button>
  )
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- 中の欄と行の ↑ ↓ を受ける
    <div class={styles.root} onKeyDown={onKeyDown}>
      <Input
        ref={(el) => (input = el)}
        icon="search"
        aria-label="フォルダを検索または作成"
        placeholder="フォルダを検索または作成"
        value={query()}
        onInput={setQuery}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault()
            const place = all()[0]
            const first = candidates()[0] ?? (place && { place })
            if (first) pick(first)
            else void create()
          }
        }}
      />
      <div ref={list} class={styles.list}>
        <Show when={fresh()}>
          {(f) => (
            <button type="button" class={styles.row} disabled={creating()} onClick={() => void create()}>
              <Icon name="plus" size={12} class={styles.add} />
              <Icon name={f().icon} size={14} class={styles.kind} />
              <span class={styles.name}>「{f().label}」を作成</span>
            </button>
          )}
        </Show>
        <Show when={candidates().length}>
          <span class={styles.group}>候補</span>
          <For each={candidates()}>{(o) => row(o)}</For>
          <div class={styles.sep} />
        </Show>
        <Show when={all().length || !fresh()}>
          <span class={styles.group}>すべてのフォルダ</span>
        </Show>
        <For
          each={all()}
          fallback={
            <Show when={!fresh()}>
              <p class={styles.none}>一致するフォルダがありません</p>
            </Show>
          }
        >
          {(p) => row({ place: p })}
        </For>
      </div>
    </div>
  )
}
