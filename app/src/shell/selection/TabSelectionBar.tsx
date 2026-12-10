import { Show, createSignal } from 'solid-js'
import { useEdits, useLibrary } from '../../app/services'
import { useSelection } from '../../media/Selection/Selection'
import { fold } from '../../model/search'
import { Presence } from '@patchouli/motion'
import { Button, TagPicker, type TagState, useActive } from '@patchouli/ui'
import { PlacePicker } from '../places/PlacePicker'
import { placesOf } from '../places/places'
import { SelectionBar } from './SelectionBar'

/** 操作しているタブか重ねて表示（Peek）の下に、選択中の項目の帯を出す。 */
export function TabSelectionBar() {
  const selection = useSelection()
  const active = useActive()
  const ids = () => selection?.ids() ?? []
  return (
    <Presence when={active() && ids().length}>
      {(n) => (
        <SelectionBar count={n()} onClear={() => selection?.clear()}>
          <ItemActions ids={ids()} />
        </SelectionBar>
      )}
    </Presence>
  )
}

/** ライブラリの項目にかける操作。フォルダを変更・タグを追加・削除 */
function ItemActions(props: { ids: string[] }) {
  const { lib } = useLibrary()
  const { moveItems, tagItems, deleteItems, allTags, recentTags } = useEdits()
  const [placing, setPlacing] = createSignal(false)
  const [tagging, setTagging] = createSignal(false)
  let placeButton!: HTMLButtonElement
  let tagButton!: HTMLButtonElement
  const items = () => props.ids.flatMap((id) => lib().byId.get(id) ?? [])
  const tagState = (tag: string): TagState => {
    const its = items()
    const n = its.filter((it) => it.tags.includes(tag)).length
    return n === 0 ? 'off' : n === its.length ? 'on' : 'mixed'
  }
  return (
    <>
      <Button
        ref={placeButton}
        size="sm"
        variant="quiet"
        aria-haspopup="dialog"
        aria-expanded={placing() ? 'true' : 'false'}
        icon="move"
        onClick={() => setPlacing(!placing())}
      >
        フォルダを変更
      </Button>
      <Button
        ref={tagButton}
        size="sm"
        variant="quiet"
        aria-haspopup="dialog"
        aria-expanded={tagging() ? 'true' : 'false'}
        icon="tag"
        onClick={() => setTagging(!tagging())}
      >
        タグを追加
      </Button>
      <Show when={deleteItems}>
        {(del) => (
          <Button size="sm" variant="quiet" icon="trash" onClick={() => del()(props.ids)}>
            削除
          </Button>
        )}
      </Show>
      <PlacePicker
        current={placesOf(items())}
        onPick={(o) => moveItems(props.ids, o.place)}
        open={placing()}
        onClose={() => setPlacing(false)}
        anchor={placeButton}
        side="top"
        align="center"
      />
      <TagPicker
        tags={allTags()}
        recent={recentTags()}
        state={tagState}
        onToggle={(tag, on) => tagItems(props.ids, tag, on)}
        open={tagging()}
        onClose={() => setTagging(false)}
        anchor={tagButton}
        side="top"
        align="center"
        fold={fold}
      />
    </>
  )
}
