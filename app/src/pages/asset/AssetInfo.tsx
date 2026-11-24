import { For, Show } from 'solid-js'
import { useBackend, useEdits, useLibrary, useNav, usePlugins } from '../../app/services'
import { isEntry } from '../../model/archive'
import { type Item, SHORTCUT_EXT, relDay, touchedLabel } from '../../model/library'
import { bytes } from '../../model/units'
import { usePage } from '../../shell/page'
import { IconButton } from '../../ui/Button/IconButton'
import {
  FieldGrid,
  FieldKey,
  MemoField,
  NameField,
  PlaceField,
  TagField,
  TextButton,
  UrlField,
  kindOf,
  useDetails,
} from '../item/fields'
import styles from './AssetInfo.module.css'

interface FileRow {
  label: string
  value: string
  /** 押して開ける値（素材が指す URL） */
  open?: () => void
}

export interface AssetInfoProps {
  item: Item
  index: number
  count: number
  /** 一覧の端で止めるかどうかは設定で決まる */
  canStep: (d: -1 | 1) => boolean
  onStep: (d: -1 | 1) => void
  nameRef?: (el: HTMLInputElement) => void
  /** アーカイブの中のファイルを開くとき。省くとライブラリの項目として開く */
  onOpenDefault?: () => void
}

/** 素材の詳細の右の列。前後の移動と、名前・所属・タグ・メモ・リンク・ファイルの情報を並べる。 */
export function AssetInfo(props: AssetInfoProps) {
  const { lib } = useLibrary()
  const backend = useBackend()
  const edits = useEdits()
  const plugins = usePlugins()
  const entry = () => (isEntry(props.item) ? props.item : undefined)
  const details = useDetails(() => (entry() ? undefined : props.item.id))
  const id = () => props.item.id
  const file = (): FileRow[] => {
    const e = entry()
    if (e)
      return [
        { label: '種類', value: kindOf(lib(), e) },
        { label: 'サイズ', value: bytes(e.size) },
        { label: 'パス', value: e.path },
      ]
    const it = props.item
    const d = details()
    const url = d?.url
    const open = plugins.viewHost?.openLink
    return [
      { label: '種類', value: kindOf(lib(), it) },
      ...(d?.rows ?? []),
      ...(url ? [{ label: 'URL', value: url, open: open && (() => open(url)) }] : []),
      ...(d && !url ? [{ label: 'サイズ', value: bytes(d.size) }] : []),
      { label: '更新日', value: it.mtime ? touchedLabel(lib().today, new Date(it.mtime)) : relDay(lib(), it.moved) },
    ]
  }
  const openDefault = () =>
    entry() ? props.onOpenDefault : backend.openItemDefault && (() => void backend.openItemDefault?.(id()))

  return (
    <aside class={styles.root} aria-label="情報">
      <div class={styles.nav}>
        <IconButton
          icon="back"
          size="sm"
          label="前の項目"
          keys="←"
          disabled={!props.canStep(-1)}
          onClick={() => props.onStep(-1)}
        />
        <span class={styles.pos}>
          {props.index + 1} / {props.count}
        </span>
        <IconButton
          icon="forward"
          size="sm"
          label="次の項目"
          keys="→"
          disabled={!props.canStep(1)}
          onClick={() => props.onStep(1)}
        />
      </div>
      <Show
        when={!entry()}
        fallback={
          <p class={styles.name}>
            {props.item.name}
            {props.item.ext && `.${props.item.ext}`}
          </p>
        }
      >
        <NameField value={props.item.name} onChange={(name) => edits.renameItem(id(), name)} ref={props.nameRef} />
        <FieldGrid>
          <FieldKey>所属</FieldKey>
          <PlaceField item={props.item} />
          <FieldKey>タグ</FieldKey>
          <TagField item={props.item} />
          <FieldKey>メモ</FieldKey>
          <MemoField item={props.item} />
          <FieldKey>URL</FieldKey>
          <UrlField
            value={props.item.url}
            required={props.item.ext === SHORTCUT_EXT}
            onChange={(url) => edits.editItem(id(), { url: url || undefined }, { url })}
            onOpen={plugins.viewHost?.openLink}
          />
          <FieldKey>リンク {lib().backOf(props.item).length}</FieldKey>
          <LinksField item={props.item} />
        </FieldGrid>
      </Show>
      <div class={styles.space} />
      <dl class={styles.file} aria-label="ファイルの詳細">
        <For each={file()}>
          {(r) => (
            <>
              <dt class={styles.label}>{r.label}</dt>
              <dd class={styles.value} title={r.value}>
                <Show when={r.open} fallback={r.value}>
                  {(open) => <TextButton onClick={() => open()()}>{r.value}</TextButton>}
                </Show>
              </dd>
            </>
          )}
        </For>
      </dl>
      <Show when={openDefault()}>
        {(open) => (
          <div class={styles.actions}>
            <TextButton onClick={() => open()()}>既定のアプリで開く</TextButton>
          </div>
        )}
      </Show>
    </aside>
  )
}

/** この素材にリンクしているノートを 1 行ずつ並べる */
function LinksField(props: { item: Item }) {
  const { lib } = useLibrary()
  const nav = useNav()
  const page = usePage()
  const notes = () => lib().backOf(props.item)
  const open = (n: Item) => {
    const v = nav.itemView(n.id)
    if (v) page.open(v)
  }
  return (
    <Show when={notes().length} fallback={<span class={styles.none}>リンクはまだありません</span>}>
      <div class={styles.links}>
        <For each={notes()}>{(n) => <TextButton onClick={() => open(n)}>{n.name}</TextButton>}</For>
      </div>
    </Show>
  )
}
