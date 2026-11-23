import { Show } from 'solid-js'
import { useBackend, useEdits, useLibrary, useNav } from '../../app/services'
import { TextList } from '../../components/controls/TextList/TextList'
import { UrlField } from '../../components/controls/UrlField/UrlField'
import type { Item } from '../../model/library'
import { bytes } from '../../model/units'
import { FactsRow, FieldGrid, FieldKey, PlaceField, TagField, TextButton, kindOf, useDetails } from '../item/fields'
import styles from './NoteInfo.module.css'

/** ノートの右の列。所属・別名・タグ・URL・ファイルの情報を並べる。 */
export function NoteInfo(props: { item: Item }) {
  const { lib } = useLibrary()
  const backend = useBackend()
  const edits = useEdits()
  const nav = useNav()
  const details = useDetails(() => props.item.id)
  const id = () => props.item.id
  const facts = () => {
    const d = details()
    return [kindOf(lib(), props.item), ...(d?.rows.map((r) => r.value) ?? []), d ? bytes(d.size) : undefined]
      .filter(Boolean)
      .join('・')
  }
  return (
    <aside class={styles.root} aria-label="情報">
      <FieldGrid>
        <FieldKey>所属</FieldKey>
        <PlaceField item={props.item} />
        <FieldKey>別名</FieldKey>
        <TextList
          name="別名"
          values={props.item.aliases ?? []}
          reject={(v) => v === props.item.name}
          onChange={(list) => edits.setAliases(id(), list)}
        />
        <FieldKey>タグ</FieldKey>
        <TagField item={props.item} />
        <FieldKey>URL</FieldKey>
        <UrlField
          aria-label="URL"
          value={props.item.url}
          onChange={(url) => edits.editItem(id(), { url: url || undefined }, { url })}
          onOpen={nav.openPage}
        />
      </FieldGrid>
      <div class={styles.space} />
      <FactsRow facts={facts()}>
        <Show when={backend.openItemDefault}>
          <TextButton onClick={() => void backend.openItemDefault?.(id())}>既定のアプリで開く</TextButton>
        </Show>
      </FactsRow>
    </aside>
  )
}
