import { Loading, createMemo, createSignal, latest } from 'solid-js'
import { type Item, type Library, type Place, newerFirst, samePlace } from '../../../model/library'
import { type Hit, type SearchFn, rankHits } from '../../../model/search'
import { SearchPalette } from '../SearchPalette/SearchPalette'
import { type Row, SearchResults } from '../SearchResults/SearchResults'

export interface LinkPickerProps {
  lib: Library
  search: SearchFn
  embed?: boolean
  place?: Place
  exclude?: string
  query?: string
  onPick: (it: Item) => void
  onCreate?: (name: string) => void
  onClose: () => void
}

export function LinkPicker(props: LinkPickerProps) {
  const [query, setQuery] = createSignal(props.query ?? '')
  const [idx, setIdx] = createSignal(0)
  const term = createMemo(() => query().trim())
  const hits = createMemo(() => {
    const q = term()
    return q ? props.search(q, []).catch((): Hit[] => []) : undefined
  })
  const near = (it: Item) => (props.place && samePlace(it, props.place) ? 0 : 1)
  const rowsWith = (list: Hit[] | undefined): Row[] => {
    const ok = (it: Item) => it.id !== props.exclude && (!props.embed || !it.note)
    const found = query().trim()
      ? rankHits(props.lib, list ?? []).filter(({ it }) => ok(it))
      : props.lib.items
          .filter(ok)
          .toSorted(newerFirst)
          .map((it) => ({ it }))
    const out: Row[] = found
      .toSorted((a, b) => near(a.it) - near(b.it))
      .slice(0, 8)
      .map((f) => ({ type: 'item', ...f }))
    const q = query().trim()
    if (q && props.onCreate && !props.embed) out.push({ type: 'create', q })
    return out
  }
  const rows = createMemo(() => rowsWith(term() ? latest(hits) : undefined))
  const rowsNow = () => {
    try {
      return rows()
    } catch {
      return rowsWith(undefined)
    }
  }
  const run = (r: Row | undefined) => {
    if (r?.type === 'item') props.onPick(r.it)
    else if (r?.type === 'create') props.onCreate?.(r.q)
  }
  return (
    <SearchPalette
      mode={props.embed ? 'embed' : 'link'}
      query={query()}
      results={
        <Loading
          fallback={
            <SearchResults lib={props.lib} rows={rowsWith(undefined)} selected={idx()} terms={[]} onRun={run} />
          }
        >
          <SearchResults lib={props.lib} rows={rows()} selected={idx()} terms={[]} onRun={run} />
        </Loading>
      }
      onClose={props.onClose}
      onQueryInput={(q) => {
        setQuery(q)
        setIdx(0)
      }}
      onInputKeyDown={(e) => {
        if (e.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          props.onClose()
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          setIdx(Math.max(0, Math.min(rowsNow().length - 1, idx() + (e.key === 'ArrowDown' ? 1 : -1))))
        } else if (e.key === 'Enter') {
          e.preventDefault()
          const q = query().trim()
          if ((e.ctrlKey || e.metaKey) && q && !props.embed) props.onCreate?.(q)
          else run(rowsNow()[idx()])
        }
      }}
    />
  )
}
