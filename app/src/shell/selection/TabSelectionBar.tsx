import { useBackend, useEdits, useLibrary } from '../../app/services'
import { useSelection } from '../../media/Selection/Selection'
import { Presence } from '@patchouli/motion'
import type { TagState } from '@patchouli/ui'
import { useTabActive } from '@patchouli/frame'
import { placesOf } from '../places/places'
import { SelectionBar } from './SelectionBar'

/** 操作しているタブの下に、選択中の項目の帯を出す。 */
export function TabSelectionBar() {
  const backend = useBackend()
  const { lib } = useLibrary()
  const { moveItems, tagItems, deleteItems, allTags, recentTags } = useEdits()
  const selection = useSelection()
  const active = useTabActive()
  const ids = () => selection?.ids() ?? []
  const items = () => ids().flatMap((id) => lib().byId.get(id) ?? [])
  const tagState = (tag: string): TagState => {
    const its = items()
    const n = its.filter((it) => it.tags.includes(tag)).length
    return n === 0 ? 'off' : n === its.length ? 'on' : 'mixed'
  }
  return (
    <Presence when={active() && ids().length}>
      {(n) => (
        <SelectionBar
          count={n()}
          place={{
            current: placesOf(items()),
            onPick: (o) => moveItems(ids(), o.place),
          }}
          tags={{
            tags: allTags(),
            recent: recentTags(),
            state: tagState,
            onToggle: (tag, on) => tagItems(ids(), tag, on),
          }}
          onDelete={backend.deleteItem && (() => deleteItems(ids()))}
          onClear={() => selection?.clear()}
        />
      )}
    </Presence>
  )
}
