import { Show } from 'solid-js'
import { useBackend, useEdits, useLibrary, useNav } from '../../app/services'
import type { Item } from '../../model/library'
import { IconButton } from '../../ui/Button/IconButton'
import { TextList } from '../../ui/TextList/TextList'
import {
  FileRows,
  InfoActions,
  InfoPane,
  InfoRow,
  InfoSection,
  InfoTitle,
  PlaceField,
  TagField,
  TextButton,
  UrlField,
  itemFileRows,
  useDetails,
} from '../item/fields'

/** ノートの右の列。所属・別名・タグ・URL と、ファイルの情報を節に分けて並べる。 */
export function NoteInfo(props: { item: Item; onClose: () => void }) {
  const { lib } = useLibrary()
  const backend = useBackend()
  const edits = useEdits()
  const nav = useNav()
  const details = useDetails(() => props.item.id)
  const id = () => props.item.id
  return (
    <InfoPane
      head={
        <>
          <InfoTitle>{props.item.name}</InfoTitle>
          <IconButton icon="close" size="sm" label="情報を閉じる" onClick={() => props.onClose()} />
        </>
      }
    >
      <InfoSection title="基本">
        <InfoRow label="所属">
          <PlaceField item={props.item} />
        </InfoRow>
        <InfoRow label="別名" stack>
          <TextList
            name="別名"
            values={props.item.aliases ?? []}
            reject={(v) => v === props.item.name}
            onChange={(list) => edits.setAliases(id(), list)}
          />
        </InfoRow>
        <InfoRow label="タグ">
          <TagField item={props.item} />
        </InfoRow>
        <InfoRow label="URL">
          <UrlField
            value={props.item.url}
            onChange={(url) => edits.editItem(id(), { url: url || undefined }, { url })}
            onOpen={nav.openPage}
          />
        </InfoRow>
      </InfoSection>
      <InfoSection title="ファイル">
        <FileRows rows={itemFileRows(lib(), props.item, details())} />
        <Show when={backend.openItemDefault}>
          <InfoActions>
            <TextButton disabled={backend.sealed} onClick={() => void backend.openItemDefault?.(id())}>
              既定のアプリで開く
            </TextButton>
          </InfoActions>
        </Show>
      </InfoSection>
    </InfoPane>
  )
}
