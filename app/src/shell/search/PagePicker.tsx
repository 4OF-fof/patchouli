import { Loading, createEffect, createMemo, createSignal, createUniqueId } from 'solid-js'
import type { Library } from '../../model/library'
import { type SearchFn, fold } from '../../model/search'
import { Palette } from './Palette'
import { createItemQuery, peek } from './query'
import { type Row, Results, optionId } from './Results'

export type PickedPage = { kind: 'project'; name: string } | { kind: 'tag'; tag: string } | { kind: 'item'; id: string }

export interface PagePickerProps {
  lib: Library
  search: SearchFn
  /** パレットの名前（「起動時に開く page を選択」など） */
  label: string
  onPick: (p: PickedPage) => void
  onClose: () => void
}

const EACH = 5
const ITEMS = 20

/** 開く page を、プロジェクト・タグ・項目から選ぶパレット。 */
export function PagePicker(props: PagePickerProps) {
  const listId = createUniqueId()
  const [idx, setIdx] = createSignal(0)
  const lib = () => props.lib
  const q = createItemQuery({ lib, search: props.search, active: () => true })
  createEffect(
    () => q.query(),
    () => {
      setIdx(0)
    },
  )
  const rows = createMemo<Row[]>(() => {
    const terms = q.parsed().terms
    const has = (s: string) => terms.every((t) => fold(s).includes(t))
    const out: Row[] = []
    for (const p of lib()
      .projects.filter((x) => has(x.name))
      .slice(0, EACH))
      out.push({ type: 'proj', p })
    const tags = [...lib().tagGroups()]
      .filter(([tag]) => has(tag))
      .toSorted((a, b) => b[1].length - a[1].length)
      .slice(0, EACH)
    for (const [tag, list] of tags) out.push({ type: 'tag', tag, n: list.length })
    if (q.query().trim()) for (const f of q.found().slice(0, ITEMS)) out.push({ type: 'item', ...f })
    return out
  })
  const pick = (r: Row | undefined) => {
    if (r?.type === 'proj') props.onPick({ kind: 'project', name: r.p.name })
    else if (r?.type === 'tag') props.onPick({ kind: 'tag', tag: r.tag })
    else if (r?.type === 'item') props.onPick({ kind: 'item', id: r.it.id })
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const n = peek(rows)?.length ?? 0
      setIdx(Math.max(0, Math.min(n - 1, idx() + (e.key === 'ArrowDown' ? 1 : -1))))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(peek(rows)?.[idx()])
    }
  }

  return (
    <Loading>
      <Palette
        label={props.label}
        placeholder="プロジェクト・タグ・項目を検索"
        query={q.query()}
        listId={listId}
        activeId={rows().length ? optionId(listId, idx()) : undefined}
        hints={[
          ['Enter', '選択'],
          ['Esc', '閉じる'],
        ]}
        results={<Results id={listId} lib={lib()} rows={rows()} selected={idx()} terms={q.terms()} onRun={pick} />}
        onQueryInput={(text) => q.setQuery(text)}
        onKeyDown={onKeyDown}
        onClose={props.onClose}
      />
    </Loading>
  )
}
