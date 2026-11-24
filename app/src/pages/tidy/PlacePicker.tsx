import { For, Show, createMemo, createSignal } from 'solid-js'
import { useLibrary } from '../../app/services'
import { type Library, type Place, ROOT, samePlace } from '../../model/library'
import { fold } from '../../model/search'
import { Icon } from '../../ui/Icon/Icon'
import { Input } from '../../ui/Input/Input'
import { Popover } from '../../ui/Popover/Popover'
import { pct } from './format'
import styles from './PlacePicker.module.css'

export interface PlaceOption {
  place: Place
  /** 候補のときの確度（0〜1） */
  p?: number
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, 'ja')

/** 所属なし、各プロジェクト、その中のグループを、親の次に子が来る順に並べる。 */
function allPlaces(lib: Library): Place[] {
  const groups = (project: string | null, parent: string | null): Place[] =>
    lib.groups
      .filter((g) => g.project === project && g.parent === parent)
      .toSorted(byName)
      .flatMap((g) => [{ project, group: g.id }, ...groups(project, g.id)])
  return [
    ROOT,
    ...groups(null, null),
    ...lib.projects.toSorted(byName).flatMap((p) => [{ project: p.name, group: null }, ...groups(p.name, null)]),
  ]
}

export interface PlacePickerProps {
  open: boolean
  onClose: () => void
  anchor?: Element
  candidates: PlaceOption[]
  current: Place
  onPick: (o: PlaceOption) => void
}

/** 所属を選ぶポップオーバー。提案の候補を先に、すべての所属をあとに並べる。 */
export function PlacePicker(props: PlacePickerProps) {
  const { lib } = useLibrary()
  const [query, setQuery] = createSignal('')
  let input: HTMLInputElement | undefined
  let list!: HTMLDivElement
  const nameOf = (p: Place) => lib().placeName(p) ?? '所属なし'
  const hit = (p: Place) => {
    const f = fold(query().trim())
    return !f || fold(nameOf(p)).includes(f)
  }
  const candidates = () => props.candidates.filter((o) => hit(o.place))
  const all = createMemo(() => allPlaces(lib()).filter(hit))
  const rows = () => [...list.querySelectorAll<HTMLElement>('button')]
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const r = rows()
    const now = e.target instanceof HTMLElement ? r.indexOf(e.target) : -1
    const next = e.key === 'ArrowDown' ? now + 1 : now - 1
    if (next < 0) input?.focus()
    else r[Math.min(next, r.length - 1)]?.focus()
  }
  const pick = (o: PlaceOption) => {
    props.onPick(o)
    props.onClose()
  }
  const row = (o: PlaceOption) => (
    <button
      type="button"
      class={styles.row}
      aria-current={samePlace(o.place, props.current) ? 'true' : undefined}
      onClick={() => pick(o)}
    >
      <Icon name="check" size={12} class={styles.check} />
      <span class={styles.name}>{nameOf(o.place)}</span>
      <Show when={o.p !== undefined}>
        <span class={styles.p}>{pct(o.p ?? 0)}%</span>
      </Show>
    </button>
  )
  return (
    <Popover
      open={props.open}
      onClose={() => {
        setQuery('')
        props.onClose()
      }}
      anchor={props.anchor}
      side="bottom"
      align="start"
      role="dialog"
      aria-label="所属を選択"
      class={styles.root}
      onOpen={() => input?.focus()}
      onKeyDown={onKeyDown}
    >
      <Input
        ref={(el) => (input = el)}
        icon="search"
        aria-label="所属を検索"
        placeholder="所属を検索"
        value={query()}
        onInput={setQuery}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault()
            const place = all()[0]
            const first = candidates()[0] ?? (place && { place })
            if (first) pick(first)
          }
        }}
      />
      <div ref={list} class={styles.list}>
        <Show when={candidates().length}>
          <span class={styles.group}>候補</span>
          <For each={candidates()}>{(o) => row(o)}</For>
          <div class={styles.sep} />
        </Show>
        <span class={styles.group}>すべての所属</span>
        <For each={all()} fallback={<p class={styles.none}>一致する所属がありません</p>}>
          {(p) => row({ place: p })}
        </For>
      </div>
    </Popover>
  )
}
